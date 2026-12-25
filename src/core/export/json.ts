/**
 * TexturePacker-compatible JSON metadata writers (SPEC §6.2).
 *
 * Pure functions — no canvas, no DOM — deterministic for a given input.
 *
 * Field semantics (SPEC §5.4/§6.2, TexturePacker documented format):
 * - `frame`            = { x, y, w, h } position in the atlas; `w`/`h` are
 *                        the PRE-rotation (trimmed, post-scale) sprite
 *                        dimensions, so a `rotated: true` entry occupies a
 *                        `h`×`w` footprint in the atlas (Phaser's JSONHash
 *                        parser and TexturePacker-compatible packers rely
 *                        on exactly this convention).
 * - `rotated`          = sprite stored rotated 90° CW (SPEC §5.4).
 * - `trimmed`          = border pixels were removed (SPEC §5.3).
 * - `spriteSourceSize` = trim offset within the source image + trimmed size
 *                        (post-scale).
 * - `sourceSize`       = original source image size (post-scale).
 * - `meta`             = app identification + atlas geometry + scale
 *                        (`meta.image` points at the matching PNG/WebP).
 */

import type { PackPlacement } from '../pack';
import { scaleDimension } from '../pack/options';
import type { TrimInfo } from '../trim';

/** Selectable JSON metadata schemas (SPEC §6.2: individually or both). */
export type AtlasJsonFormat = 'hash' | 'array';

/** Per-source-sprite information needed to emit frame entries. */
export interface JsonFrameSource {
  /** Trim info of the original (pre-trim) sprite image. */
  trim: TrimInfo;
  /**
   * Pixels were kept at original dimensions ("keep original size", SPEC
   * §5.3): the frame covers the whole source, so `trimmed` is false.
   */
  keepOriginalSize?: boolean;
  /** Base file name for the array schema's `filename` field. */
  fileName?: string;
}

/** Atlas-level inputs for the `meta` block / `filename` defaults. */
export interface AtlasJsonMeta {
  /** File name of the matching atlas image (`meta.image`, SPEC §6.2). */
  image: string;
  /** Used (content-tight) atlas extents. */
  width: number;
  height: number;
  /** Effective global scale recorded as `meta.scale` (SPEC §5.6). */
  scale: number;
}

/** One frame entry, shared by both schemas (SPEC §6.2). */
export interface JsonAtlasFrame {
  frame: { x: number; y: number; w: number; h: number };
  rotated: boolean;
  trimmed: boolean;
  spriteSourceSize: { x: number; y: number; w: number; h: number };
  sourceSize: { w: number; h: number };
}

/** JSON Array entries add `filename` (SPEC §6.2). */
export interface JsonAtlasArrayEntry extends JsonAtlasFrame {
  filename: string;
}

/** JSON Hash document (Phaser 3 / PixiJS loader format). */
export interface JsonAtlasHash {
  frames: Record<string, JsonAtlasFrame>;
  meta: {
    app: 'sprite-maker';
    version: '1';
    image: string;
    format: 'RGBA8888';
    size: { w: number; h: number };
    scale: number;
  };
}

/** Default `filename` for the array schema. */
function defaultFileName(name: string): string {
  return `${name}.png`;
}

/**
 * Build one frame entry from a placement + its source sprite's trim info.
 *
 * `sources` is indexed like `PackSprite.sourceIndex`; a missing entry
 * degrades to an untrimmed frame with zero offset (the packer guarantees
 * valid placements, this keeps the writer total).
 */
export function buildJsonFrame(
  placement: PackPlacement,
  source: JsonFrameSource | undefined,
  meta: AtlasJsonMeta,
): JsonAtlasFrame {
  const frame = {
    x: placement.x,
    y: placement.y,
    // PRE-rotation dimensions (SPEC §5.4): rotated entries occupy h×w.
    w: placement.sourceWidth,
    h: placement.sourceHeight,
  };

  if (!source || source.keepOriginalSize) {
    // Untrimmed (or centred at original size): frame spans the whole source.
    const w = source
      ? scaleDimension(source.trim.sourceWidth, meta.scale)
      : placement.sourceWidth;
    const h = source
      ? scaleDimension(source.trim.sourceHeight, meta.scale)
      : placement.sourceHeight;
    return {
      frame,
      rotated: placement.rotated,
      trimmed: false,
      spriteSourceSize: { x: 0, y: 0, w: frame.w, h: frame.h },
      sourceSize: { w, h },
    };
  }

  const { trim } = source;
  return {
    frame,
    rotated: placement.rotated,
    trimmed: trim.trimmed,
    spriteSourceSize: {
      x: trim.rect.x,
      y: trim.rect.y,
      w: frame.w,
      h: frame.h,
    },
    sourceSize: {
      w: scaleDimension(trim.sourceWidth, meta.scale),
      h: scaleDimension(trim.sourceHeight, meta.scale),
    },
  };
}

/** Build the JSON Hash document for one atlas bin (SPEC §6.2). */
export function buildJsonHash(
  placements: readonly PackPlacement[],
  sources: readonly (JsonFrameSource | undefined)[],
  meta: AtlasJsonMeta,
): JsonAtlasHash {
  const frames: Record<string, JsonAtlasFrame> = {};
  for (const placement of placements) {
    const source =
      placement.sourceIndex === undefined ? undefined : sources[placement.sourceIndex];
    frames[placement.name] = buildJsonFrame(placement, source, meta);
  }
  return {
    frames,
    meta: {
      app: 'sprite-maker',
      version: '1',
      image: meta.image,
      format: 'RGBA8888',
      size: { w: meta.width, h: meta.height },
      scale: meta.scale,
    },
  };
}

/** Build the JSON Array document for one atlas bin (SPEC §6.2). */
export function buildJsonArray(
  placements: readonly PackPlacement[],
  sources: readonly (JsonFrameSource | undefined)[],
  meta: AtlasJsonMeta,
): JsonAtlasArrayEntry[] {
  return placements.map((placement) => {
    const source =
      placement.sourceIndex === undefined ? undefined : sources[placement.sourceIndex];
    const entry = buildJsonFrame(placement, source, meta) as JsonAtlasArrayEntry;
    entry.filename = source?.fileName ?? defaultFileName(placement.name);
    return entry;
  });
}

/**
 * Serialize a JSON document deterministically (SPEC §5.6): stable key
 * order (insertion order of the builders above) + 2-space indentation.
 * Same input ⇒ byte-identical output.
 */
export function serializeAtlasJson(value: unknown): string {
  return JSON.stringify(value, null, 2);
}