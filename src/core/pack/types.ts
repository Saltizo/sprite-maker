/**
 * Shared types and constants for the packing core (SPEC §5).
 *
 * Framework-free: no DOM APIs are required, so the same packer code runs in
 * a worker, on the main thread, or in a future CLI host (SPEC §8.3).
 */

/** Layout modes exposed by the packer API (SPEC §5.1). */
export type PackLayoutMode = 'grid' | 'shelf' | 'maxrects';

/** Default pixel gap between sprites on the sheet (SPEC §5.2). */
export const DEFAULT_PADDING = 2;

/** Default global output scale (SPEC §5.6). */
export const DEFAULT_SCALE = 1;

/** Allowed global scale range (SPEC §5.6: 0.25x–4x). */
export const MIN_SCALE = 0.25;
export const MAX_SCALE = 4;

/** Allowed extrude/bleed range in pixels (SPEC §5.5: 0–4 px). */
export const MIN_EXTRUDE = 0;
export const MAX_EXTRUDE = 4;

/**
 * One sprite to pack. Dimensions are the sprite's pixel size at pack time
 * (after trimming, before scaling — the packer applies `scale` itself).
 */
export interface PackSprite {
  /** Unique frame name (ingest guarantees de-duplicated names). */
  name: string;
  /** Sprite width in pixels (pre-scale). Must be finite and >= 1. */
  width: number;
  /** Sprite height in pixels (pre-scale). Must be finite and >= 1. */
  height: number;
  /**
   * Optional source reference echoed back on the placement — WP4 uses it to
   * map a placement to its source sprite (pixels, trim info) without
   * relying on name lookups.
   */
  sourceIndex?: number;
}

/** Options for one `packSprites` call. */
export interface PackOptions {
  /** Layout algorithm (SPEC §5.1). */
  mode: PackLayoutMode;
  /** Maximum bin (atlas) width in pixels. Required, finite, >= 1. */
  maxWidth: number;
  /** Maximum bin (atlas) height in pixels. Required, finite, >= 1. */
  maxHeight: number;
  /**
   * Base pixel gap between sprite footprints (SPEC §5.2). Default 2.
   * Negative or non-finite values are clamped to 0 with a warning.
   */
  padding?: number;
  /**
   * Extrude/bleed in pixels (SPEC §5.5), 0–4, default 0. Adds bleed headroom
   * to the base spacing: the gap between footprints is `padding + extrude`.
   * Values outside 0–4 are clamped with a warning.
   */
  extrude?: number;
  /**
   * Allow 90° CW rotation during packing (SPEC §5.4). Default off.
   * Only honoured by `maxrects` mode; grid/shelf ignore it with a warning.
   */
  allowRotation?: boolean;
  /**
   * Global output scale applied at pack time (SPEC §5.6), 0.25x–4x, default 1.
   * Each placement dimension is `max(1, round(dim * scale))`. Values outside
   * the range are clamped with a warning.
   */
  scale?: number;
  /**
   * Nearest-neighbour flag for WP4's composite (`imageSmoothingEnabled =
   * false`); echoed on the result, never inspected by the packer.
   */
  nearestNeighbour?: boolean;
  /**
   * Allow multiple bins (SPEC §2-J4). Default true. When false, packing is
   * restricted to a single `maxWidth`×`maxHeight` bin; sprites that do not
   * fit are reported as unplaced (`overflow`) with a warning.
   */
  multiBin?: boolean;
}

/** Why a sprite could not be placed. */
export type PackUnplacedReason = 'oversized' | 'overflow' | 'invalid';

/** A sprite the packer could not place, with the reason. */
export interface PackUnplaced {
  name: string;
  reason: PackUnplacedReason;
  sourceIndex?: number;
}

/**
 * One placed sprite inside a bin.
 *
 * - `x`/`y` are the top-left corner within the bin (SPEC §5.6 alignment).
 * - `width`/`height` are the footprint dimensions in the atlas, i.e. AFTER a
 *   90° rotation when `rotated` is true.
 * - `sourceWidth`/`sourceHeight` are the pre-rotation sprite dimensions
 *   (post-scale), so WP4 can emit TexturePacker-style frame entries (SPEC
 *   §5.4/§6.2) without recomputing.
 * - `extrude` is the effective bleed in pixels; WP4 duplicates the
 *   outermost pixel ring into the surrounding gap at composite time
 *   (SPEC §5.5 — the packer only plans and labels it).
 */
export interface PackPlacement {
  name: string;
  x: number;
  y: number;
  /** Footprint width in the atlas (post-rotation). */
  width: number;
  /** Footprint height in the atlas (post-rotation). */
  height: number;
  /** Whether the sprite was rotated 90° CW for packing (SPEC §5.4). */
  rotated: boolean;
  /** Pre-rotation sprite width at pack time (post-scale). */
  sourceWidth: number;
  /** Pre-rotation sprite height at pack time (post-scale). */
  sourceHeight: number;
  /** Effective extrude/bleed in pixels for this placement (0 when none). */
  extrude: number;
  /** Echo of `PackSprite.sourceIndex` when provided. */
  sourceIndex?: number;
}

/** One atlas bin. `width`/`height` are the used (content-tight) extents. */
export interface PackBin {
  /** 0-based bin index; WP4 emits `atlas-<index+1>` files per bin. */
  index: number;
  /** Used bin width in pixels (<= maxWidth). */
  width: number;
  /** Used bin height in pixels (<= maxHeight). */
  height: number;
  /** Placements in pack order (deterministic for a given input order). */
  placements: PackPlacement[];
}

/** Warning codes emitted by the packer. Never fatal — packing continues. */
export type PackWarningCode =
  | 'no-sprites'
  | 'invalid-sprite'
  | 'oversized-sprite'
  | 'single-bin-overflow'
  | 'padding-clamped'
  | 'extrude-clamped'
  | 'scale-clamped'
  | 'rotation-mode-ignored'
  | 'multi-bin-fallback';

/** A non-fatal problem detected during packing (SPEC §4: errors never abort). */
export interface PackWarning {
  code: PackWarningCode;
  message: string;
  /** Affected sprite names, when the warning is per-sprite. */
  names?: string[];
}

/**
 * Result of one packing run. Pure data — WP4 renders each bin and emits
 * TexturePacker-style frame entries from it (SPEC §6.2); `scale`,
 * `nearestNeighbour`, `padding` and `extrude` are echoed for the JSON
 * metadata (`meta.scale`, smoothing flag) and composite pass.
 */
export interface PackResult {
  /** Layout mode that produced this result. */
  mode: PackLayoutMode;
  /** Bins in order; empty when nothing could be packed. */
  bins: PackBin[];
  /** Sprites the packer could not place (oversized / overflow / invalid). */
  unplaced: PackUnplaced[];
  /** Non-fatal warnings (clamps, oversizes, overflow, fallbacks). */
  warnings: PackWarning[];
  /** Effective base padding in pixels (user value, clamped). */
  padding: number;
  /** Effective extrude in pixels (user value, clamped). */
  extrude: number;
  /** Effective global scale (user value, clamped). */
  scale: number;
  /** Echo of the nearest-neighbour flag for WP4. */
  nearestNeighbour: boolean;
  /** Whether rotation was requested (effective only in maxrects mode). */
  allowRotation: boolean;
}