/**
 * Pack pipeline (SPEC §5–§6): the shared orchestration behind the pack
 * worker and the chunked main-thread fallback — trim (SPEC §5.3) → pack
 * (WP3) → composite (SPEC §5.5/§5.6) → encode (SPEC §6.1) → TexturePacker
 * JSON metadata (SPEC §6.2).
 *
 * Canvas access is injected via `RenderDeps`, and an optional `yieldStep`
 * hook lets the main-thread fallback stay responsive (SPEC §7.6) while the
 * worker runs the same code unchunked.
 */

import {
  buildJsonArray,
  buildJsonHash,
  serializeAtlasJson,
  type AtlasJsonFormat,
  type JsonFrameSource,
} from '../export/json';
import { packSprites, type PackBin, type PackOptions, type PackResult } from '../pack';
import { trimToPixels, type RgbaImage, type TrimInfo } from '../trim';
import { renderAtlas } from './composite';
import type { RenderCanvas, RenderDeps, RenderImageFormat } from './types';
import type { PackProgressPhase } from '../../workers/pack-protocol';

/** One sprite entering the pipeline: decoded pixels plus naming metadata. */
export interface PipelineSpriteInput {
  /** Sanitized frame name (ingest naming). */
  name: string;
  /** Original base file name (JSON Array `filename` metadata). */
  fileName?: string;
  /** Full decoded image (pre-trim) as raw RGBA. */
  pixels: RgbaImage;
}

/** Options for `runPackPipeline`. */
export interface PipelineOptions {
  /** Packing options (mode, bin size, padding, extrude, scale, …). */
  pack: PackOptions;
  /** Keep trimmed pixels centred at original dimensions (SPEC §5.3). */
  keepOriginalSize?: boolean;
  /**
   * Trim transparent borders (SPEC §5.3). Default true. When false, sprites
   * are packed/composited at their full source size and the per-sprite
   * metadata reports `trimmed: false` with a full-extent rect.
   */
  trim?: boolean;
  /** JSON schemas to emit per atlas; default `['hash']` (SPEC §6.2). */
  jsonFormats?: readonly AtlasJsonFormat[];
  /** Atlas image format; default `png` (SPEC §6.1). */
  imageFormat?: RenderImageFormat;
  /** WebP encode quality 0–1 (ignored for PNG). */
  webpQuality?: number;
  /**
   * Awaited between sprites and between bins so the chunked main-thread
   * fallback yields to the event loop / rAF (SPEC §7.6). Workers omit it.
   */
  yieldStep?: () => Promise<void>;
  /**
   * WP7 incremental progress (SPEC §7.6): called as work units complete in
   * each phase — per sprite in trim/render, once per pack call, per bin in
   * encode. Purely informational; does not affect output determinism.
   */
  onProgress?: (phase: PackProgressPhase, completed: number, total: number) => void;
}

/** Per-sprite pipeline metadata (trim results echoed for UI/export). */
export interface PipelineSpriteResult {
  name: string;
  trim: TrimInfo;
  keepOriginalSize: boolean;
}

/** One rendered + encoded + described atlas bin. */
export interface PipelineAtlasResult {
  /** 1-based atlas number: files are `atlas-<n>.*` (SPEC §6.2/§6.4). */
  number: number;
  /** Used (content-tight) atlas extents. */
  width: number;
  height: number;
  /** Atlas image file name, e.g. `atlas-1.png`. */
  imageName: string;
  /** Encoded atlas image (PNG by default, optional WebP). */
  image: Blob;
  /** JSON Hash file name, e.g. `atlas-1.json`. */
  hashJsonName: string;
  /** Serialized JSON Hash (present when `hash` is selected). */
  hashJson?: string;
  /** JSON Array file name, e.g. `atlas-1-array.json`. */
  arrayJsonName?: string;
  /** Serialized JSON Array (present when `array` is selected). */
  arrayJson?: string;
  /** Composited canvas (preview source; workers may drop it after encode). */
  canvas: RenderCanvas;
  /** The pack bin this atlas was rendered from. */
  bin: PackBin;
}

/** Full pipeline output. */
export interface PipelineResult {
  /** Packing result: bins, placements, warnings, unplaced (SPEC §4/§5). */
  pack: PackResult;
  /** Trim results per input sprite (same order as the input). */
  sprites: PipelineSpriteResult[];
  /** Rendered atlases, one per bin, in bin order. */
  atlases: PipelineAtlasResult[];
}

/** Read RGBA pixels off any drawable source via the deps seam. */
export function rgbaFromImageSource(
  source: CanvasImageSource,
  width: number,
  height: number,
  deps: RenderDeps,
): RgbaImage {
  const canvas = deps.createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('pack pipeline: canvas has no 2D context for pixel readback');
  ctx.drawImage(source, 0, 0);
  const imageData = ctx.getImageData(0, 0, width, height);
  return { data: imageData.data, width, height };
}

/** File extension for an atlas image format. */
export function imageExtension(format: RenderImageFormat): string {
  return format === 'webp' ? 'webp' : 'png';
}

/**
 * Run the full pack pipeline. Deterministic: same sprite pixels + options
 * produce byte-identical atlas images and JSON (SPEC §5.6; PNG encoding
 * determinism is per browser engine — verified in the Chromium test).
 */
export async function runPackPipeline(
  inputs: readonly PipelineSpriteInput[],
  options: PipelineOptions,
  deps: RenderDeps,
): Promise<PipelineResult> {
  const keepOriginalSize = options.keepOriginalSize ?? false;
  const imageFormat = options.imageFormat ?? 'png';
  const jsonFormats: readonly AtlasJsonFormat[] = options.jsonFormats ?? ['hash'];

  // 1) Trim every sprite (SPEC §5.3) — yields between sprites when asked.
  const trimEnabled = options.trim ?? true;
  const onProgress = options.onProgress;
  const trimmed: RgbaImage[] = [];
  const spriteResults: PipelineSpriteResult[] = [];
  onProgress?.('trim', 0, inputs.length);
  for (let i = 0; i < inputs.length; i += 1) {
    const input = inputs[i];
    if (trimEnabled) {
      const trimmedPixels = trimToPixels(input.pixels, { keepOriginalSize });
      trimmed.push({ data: trimmedPixels.data, width: trimmedPixels.width, height: trimmedPixels.height });
      spriteResults.push({
        name: input.name,
        trim: trimmedPixels.info,
        keepOriginalSize,
      });
    } else {
      // Trim disabled: pass the source pixels through untouched and report
      // a full-extent, untrimmed rect (SPEC §5.3 on/off variant).
      trimmed.push({ data: input.pixels.data, width: input.pixels.width, height: input.pixels.height });
      spriteResults.push({
        name: input.name,
        trim: {
          rect: { x: 0, y: 0, w: input.pixels.width, h: input.pixels.height },
          trimmed: false,
          sourceWidth: input.pixels.width,
          sourceHeight: input.pixels.height,
        },
        keepOriginalSize,
      });
    }
    onProgress?.('trim', i + 1, inputs.length);
    if (options.yieldStep) await options.yieldStep();
  }

  // 2) Pack (WP3): trimmed, pre-scale dimensions; sourceIndex = input index.
  const packSpritesInput = inputs.map((input, index) => ({
    name: input.name,
    width: trimmed[index].width,
    height: trimmed[index].height,
    sourceIndex: index,
  }));
  onProgress?.('pack', 0, 1);
  const pack = packSprites(packSpritesInput, options.pack);
  onProgress?.('pack', 1, 1);

  // 3) Composite every bin (SPEC §5.5/§5.6). Scale is already baked into
  // the placements' source dimensions by the packer, so the compositor
  // only needs the smoothing flag.
  const atlases = renderAtlas(pack.bins, trimmed, deps, {
    nearestNeighbour: pack.nearestNeighbour,
    onPlacementProgress: onProgress
      ? (completed, total) => onProgress('render', completed, total)
      : undefined,
  });

  // 4) Encode + describe each atlas (SPEC §6.1/§6.2) — yields between bins.
  const results: PipelineAtlasResult[] = [];
  const sources: (JsonFrameSource | undefined)[] = inputs.map((input, index) => ({
    trim: spriteResults[index].trim,
    keepOriginalSize: spriteResults[index].keepOriginalSize,
    fileName: input.fileName,
  }));

  for (let i = 0; i < atlases.length; i += 1) {
    const atlas = atlases[i];
    const bin = atlas.bin;
    const number = bin.index + 1;
    const imageName = `atlas-${number}.${imageExtension(imageFormat)}`;
    const meta = {
      image: imageName,
      width: bin.width,
      height: bin.height,
      scale: pack.scale,
    };

    onProgress?.('encode', i, atlases.length);
    const image = await deps.encode(atlas.canvas, imageFormat, options.webpQuality);
    onProgress?.('encode', i + 1, atlases.length);

    const result: PipelineAtlasResult = {
      number,
      width: bin.width,
      height: bin.height,
      imageName,
      image,
      hashJsonName: `atlas-${number}.json`,
      bin,
      canvas: atlas.canvas,
    };
    if (jsonFormats.includes('hash')) {
      result.hashJson = serializeAtlasJson(buildJsonHash(bin.placements, sources, meta));
    }
    if (jsonFormats.includes('array')) {
      result.arrayJsonName = `atlas-${number}-array.json`;
      result.arrayJson = serializeAtlasJson(buildJsonArray(bin.placements, sources, meta));
    }
    results.push(result);
    if (options.yieldStep) await options.yieldStep();
  }

  return { pack, sprites: spriteResults, atlases: results };
}