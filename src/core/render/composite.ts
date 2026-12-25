/**
 * Atlas compositing (SPEC §5–§6): draws trimmed sprite pixels onto one
 * canvas per pack bin, honouring rotation (SPEC §5.4), scale (SPEC §5.6)
 * and extrude bleed (SPEC §5.5).
 *
 * Canvas access goes exclusively through the injected `RenderDeps` seam
 * (`OffscreenCanvas` in the pack worker, `HTMLCanvasElement` in the chunked
 * main-thread fallback, recording fakes in unit tests).
 *
 * Determinism (SPEC §5.6): placements are drawn strictly in pack order.
 * Composite happens in two passes so mid-gap bleeds resolve the same way
 * every run:
 *   1. every extrude ring, in placement order (a later ring overwrites an
 *      earlier one where two bleed regions overlap),
 *   2. every sprite pixel block, in placement order (sprites always cover
 *      bleed from themselves and others).
 */

import type { PackBin, PackPlacement } from '../pack';
import type { RgbaImage } from '../trim';
import { extrudeRgba } from './extrude';
import type { RenderAtlasOptions, RenderCanvas, RenderContext2D, RenderDeps, RenderedAtlas } from './types';

/** 90° clockwise rotation used for `rotated` placements (SPEC §5.4). */
const ROTATION_CW = Math.PI / 2;

/**
 * Composite every bin of a packing result.
 *
 * `sprites` is indexed like `PackSprite.sourceIndex` (WP2/WP3 pipeline):
 * `sprites[placement.sourceIndex]` supplies the trimmed pixel buffer for a
 * placement. `null`/missing entries draw nothing (the packer already
 * guarantees placements exist for valid sprites; this keeps compositing
 * total rather than throwing on malformed input).
 */
export function renderAtlas(
  bins: readonly PackBin[],
  sprites: readonly (RgbaImage | null | undefined)[],
  deps: RenderDeps,
  options: RenderAtlasOptions = {},
): RenderedAtlas[] {
  const nearest = options.nearestNeighbour ?? false;
  const onPlacementProgress = options.onPlacementProgress;

  // WP7 progress: one running counter across all bins, so the UI sees a
  // single monotonic render phase regardless of bin count.
  const totalPlacements = onPlacementProgress
    ? bins.reduce((sum, bin) => sum + bin.placements.length, 0)
    : 0;
  if (onPlacementProgress) onPlacementProgress(0, totalPlacements);
  let completed = 0;

  return bins.map((bin) =>
    renderBin(bin, sprites, deps, nearest, onPlacementProgress ? () => {
      completed += 1;
      onPlacementProgress(completed, totalPlacements);
    } : undefined),
  );
}

function renderBin(
  bin: PackBin,
  sprites: readonly (RgbaImage | null | undefined)[],
  deps: RenderDeps,
  nearest: boolean,
  onPlacement?: () => void,
): RenderedAtlas {
  const canvas = deps.createCanvas(bin.width, bin.height);
  const ctx = requireContext(canvas, bin);
  // Nearest-neighbour for pixel art; bilinear otherwise (SPEC §5.6).
  ctx.imageSmoothingEnabled = !nearest;
  ctx.clearRect(0, 0, bin.width, bin.height);

  // Sprite pixel canvases, materialised lazily and cached per sprite.
  const spriteCanvases = new Map<number, RenderCanvas>();
  const spriteCanvas = (index: number): RenderCanvas | null => {
    const cached = spriteCanvases.get(index);
    if (cached) return cached;
    const sprite = sprites[index];
    if (!sprite || sprite.width < 1 || sprite.height < 1) return null;
    const created = materialiseSprite(sprite, deps);
    spriteCanvases.set(index, created);
    return created;
  };

  // Pass 1 — extrude rings first, in placement order (deterministic bleed).
  for (const placement of bin.placements) {
    drawExtrudeRing(ctx, placement, sprites, deps);
  }

  // Pass 2 — sprite pixels on top, in placement order.
  for (const placement of bin.placements) {
    drawSprite(ctx, placement, sprites, spriteCanvas);
    onPlacement?.();
  }

  return { bin, canvas };
}

/** Upload a trimmed RGBA buffer to its own canvas for drawImage sampling. */
function materialiseSprite(sprite: RgbaImage, deps: RenderDeps): RenderCanvas {
  const canvas = deps.createCanvas(sprite.width, sprite.height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('renderAtlas: sprite canvas has no 2D context');
  const imageData = ctx.createImageData(sprite.width, sprite.height);
  imageData.data.set(sprite.data);
  ctx.putImageData(imageData, 0, 0);
  return canvas;
}

/**
 * The seam's `RenderCanvas` is structurally an OffscreenCanvas or an
 * HTMLCanvasElement at runtime (both valid `CanvasImageSource`s); the
 * minimal interface just doesn't restate every platform member.
 */
function asDrawable(canvas: RenderCanvas): CanvasImageSource {
  return canvas as unknown as CanvasImageSource;
}

/** Draw one placement's sprite pixels (optionally rotated 90° CW). */
function drawSprite(
  ctx: RenderContext2D,
  placement: PackPlacement,
  sprites: readonly (RgbaImage | null | undefined)[],
  spriteCanvas: (index: number) => RenderCanvas | null,
): void {
  const sprite =
    placement.sourceIndex === undefined ? undefined : sprites[placement.sourceIndex];
  if (!sprite) return;
  const source = spriteCanvas(spriteIndex(placement));
  if (!source) return;

  if (placement.rotated) {
    // 90° CW: local unrotated rect maps onto the (swapped) atlas footprint.
    ctx.save();
    ctx.translate(placement.x + placement.width, placement.y);
    ctx.rotate(ROTATION_CW);
    ctx.drawImage(
      asDrawable(source),
      0,
      0,
      sprite.width,
      sprite.height,
      0,
      0,
      placement.sourceWidth,
      placement.sourceHeight,
    );
    ctx.restore();
    return;
  }

  ctx.drawImage(
    asDrawable(source),
    0,
    0,
    sprite.width,
    sprite.height,
    placement.x,
    placement.y,
    placement.sourceWidth,
    placement.sourceHeight,
  );
}

/** Placement's sprite index (placements without one draw nothing). */
function spriteIndex(placement: PackPlacement): number {
  return placement.sourceIndex ?? -1;
}

/**
 * Draw one placement's extrude ring (SPEC §5.5): the outermost pixel ring
 * duplicated `extrude` px outward into the padding gap, via the pure
 * `extrudeRgba` function. The ring is `extrude` pixels thick at OUTPUT
 * resolution regardless of `scale`.
 */
function drawExtrudeRing(
  ctx: RenderContext2D,
  placement: PackPlacement,
  sprites: readonly (RgbaImage | null | undefined)[],
  deps: RenderDeps,
): void {
  const e = placement.extrude;
  if (e <= 0) return;
  const sprite =
    placement.sourceIndex === undefined ? undefined : sprites[placement.sourceIndex];
  if (!sprite || sprite.width < 1 || sprite.height < 1) return;

  // Pure ring duplication on the RGBA buffer (unit-testable, no canvas).
  const extruded = extrudeRgba(sprite.data, sprite.width, sprite.height, e);
  const extrudedWidth = sprite.width + 2 * e;
  const extrudedHeight = sprite.height + 2 * e;

  const canvas = deps.createCanvas(extrudedWidth, extrudedHeight);
  const ectx = canvas.getContext('2d');
  if (!ectx) throw new Error('renderAtlas: extrude canvas has no 2D context');
  const imageData = ectx.createImageData(extrudedWidth, extrudedHeight);
  imageData.data.set(extruded);
  ectx.putImageData(imageData, 0, 0);

  // Target size in atlas pixels: scaled sprite block + e px ring each side.
  const targetWidth = placement.sourceWidth + 2 * e;
  const targetHeight = placement.sourceHeight + 2 * e;

  if (placement.rotated) {
    ctx.save();
    // Footprint grows by e on every side; compensate in the translate so the
    // rotated ring lands at (x - e, y - e) … (x + width + e, y + height + e).
    ctx.translate(placement.x + placement.width + e, placement.y - e);
    ctx.rotate(ROTATION_CW);
    ctx.drawImage(
      asDrawable(canvas),
      0,
      0,
      extrudedWidth,
      extrudedHeight,
      0,
      0,
      targetWidth,
      targetHeight,
    );
    ctx.restore();
    return;
  }

  ctx.drawImage(
    asDrawable(canvas),
    0,
    0,
    extrudedWidth,
    extrudedHeight,
    placement.x - e,
    placement.y - e,
    targetWidth,
    targetHeight,
  );
}

/** getContext('2d') with a thrown error instead of null (programmer/env fault). */
function requireContext(canvas: RenderCanvas, bin: PackBin): RenderContext2D {
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error(
      `renderAtlas: no 2D context for atlas bin ${bin.index} (${bin.width}×${bin.height})`,
    );
  }
  return ctx;
}