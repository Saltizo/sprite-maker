/**
 * Option resolution and shared numeric helpers for the packing core
 * (SPEC §5.2–§5.6). Pure functions; warnings are collected by the caller so
 * the mode packers stay free of validation concerns.
 */

import {
  DEFAULT_PADDING,
  DEFAULT_SCALE,
  MAX_EXTRUDE,
  MAX_SCALE,
  MIN_EXTRUDE,
  MIN_SCALE,
  type PackLayoutMode,
  type PackOptions,
  type PackWarning,
} from './types';

/** Fully validated, defaulted packer options. */
export interface ResolvedPackOptions {
  mode: PackLayoutMode;
  maxWidth: number;
  maxHeight: number;
  padding: number;
  extrude: number;
  allowRotation: boolean;
  scale: number;
  nearestNeighbour: boolean;
  multiBin: boolean;
}

const LAYOUT_MODES: readonly PackLayoutMode[] = ['grid', 'shelf', 'maxrects'];

/**
 * Validate and default `options`, appending a warning for every clamped or
 * defaulted value. Throws `RangeError` only for programmer errors (unknown
 * mode, unusable bin size) — everything user-tunable is clamped instead.
 */
export function resolvePackOptions(
  options: PackOptions,
  warnings: PackWarning[],
): ResolvedPackOptions {
  const mode = options.mode;
  if (!LAYOUT_MODES.includes(mode)) {
    throw new RangeError(
      `packSprites: unknown layout mode "${String(mode)}" (expected grid, shelf or maxrects)`,
    );
  }

  const maxWidth = Math.floor(options.maxWidth);
  const maxHeight = Math.floor(options.maxHeight);
  if (!Number.isFinite(options.maxWidth) || maxWidth < 1) {
    throw new RangeError(`packSprites: maxWidth must be a finite number >= 1, got ${String(options.maxWidth)}`);
  }
  if (!Number.isFinite(options.maxHeight) || maxHeight < 1) {
    throw new RangeError(`packSprites: maxHeight must be a finite number >= 1, got ${String(options.maxHeight)}`);
  }

  // Padding (SPEC §5.2): default 2; clamp negatives to 0.
  let padding = options.padding ?? DEFAULT_PADDING;
  if (!Number.isFinite(padding)) {
    warnings.push({
      code: 'padding-clamped',
      message: `padding ${String(options.padding)} is not finite; using default ${DEFAULT_PADDING}`,
    });
    padding = DEFAULT_PADDING;
  } else if (padding < 0) {
    warnings.push({
      code: 'padding-clamped',
      message: `padding ${padding} is negative; clamped to 0`,
    });
    padding = 0;
  }
  padding = Math.floor(padding);

  // Extrude (SPEC §5.5): default 0; clamp to 0–4.
  let extrude = options.extrude ?? 0;
  if (!Number.isFinite(extrude)) {
    warnings.push({
      code: 'extrude-clamped',
      message: `extrude ${String(options.extrude)} is not finite; using 0`,
    });
    extrude = 0;
  } else if (extrude < MIN_EXTRUDE || extrude > MAX_EXTRUDE) {
    const clamped = Math.min(Math.max(extrude, MIN_EXTRUDE), MAX_EXTRUDE);
    warnings.push({
      code: 'extrude-clamped',
      message: `extrude ${extrude} outside ${MIN_EXTRUDE}–${MAX_EXTRUDE}; clamped to ${clamped}`,
    });
    extrude = clamped;
  }
  extrude = Math.floor(extrude);

  // Scale (SPEC §5.6): default 1; clamp to 0.25–4.
  let scale = options.scale ?? DEFAULT_SCALE;
  if (!Number.isFinite(scale)) {
    warnings.push({
      code: 'scale-clamped',
      message: `scale ${String(options.scale)} is not finite; using ${DEFAULT_SCALE}`,
    });
    scale = DEFAULT_SCALE;
  } else if (scale < MIN_SCALE || scale > MAX_SCALE) {
    const clamped = Math.min(Math.max(scale, MIN_SCALE), MAX_SCALE);
    warnings.push({
      code: 'scale-clamped',
      message: `scale ${scale} outside ${MIN_SCALE}–${MAX_SCALE}; clamped to ${clamped}`,
    });
    scale = clamped;
  }

  return {
    mode,
    maxWidth,
    maxHeight,
    padding,
    extrude,
    allowRotation: options.allowRotation === true,
    scale,
    nearestNeighbour: options.nearestNeighbour === true,
    multiBin: options.multiBin !== false,
  };
}

/**
 * One placement dimension after scaling (SPEC §5.6): rounded to the nearest
 * integer pixel with a floor of 1, so a sprite never collapses to zero size.
 */
export function scaleDimension(value: number, scale: number): number {
  return Math.max(1, Math.round(value * scale));
}

/**
 * Effective gap between sprite footprints (SPEC §5.2 + §5.5): the base
 * padding plus the extrude bleed headroom. With the default extrude of 0
 * the gap is exactly the padding.
 */
export function effectiveSpacing(padding: number, extrude: number): number {
  return padding + extrude;
}