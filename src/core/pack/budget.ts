/**
 * Total-pixel budget check (SPEC §4 / §7.6): warn when the total sprite
 * pixels of a set approach atlas capacity. Pure function — WP5/WP7 surface
 * the report in the UI (warning banners, status bar).
 *
 * The estimate uses the same scaling rule as the packer
 * (`max(1, round(dim * scale))`) and compares raw sprite pixels against the
 * total capacity of the target bins. Spacing (padding/extrude) is *not*
 * included — callers wanting a conservative figure can pass padded sizes.
 */

import { scaleDimension } from './options';
import { DEFAULT_SCALE, MAX_SCALE, MIN_SCALE } from './types';

/** Atlas capacity the sprite set is checked against. */
export interface PixelBudgetCapacity {
  /** Width of one bin in pixels. */
  maxWidth: number;
  /** Height of one bin in pixels. */
  maxHeight: number;
  /** Number of bins available (default 1). */
  binCount?: number;
}

/** Options for the budget check. */
export interface PixelBudgetOptions {
  /** Scale applied to sprites before summing (default 1, clamped 0.25–4). */
  scale?: number;
  /** Warn once utilisation exceeds this fraction (default 0.9). */
  threshold?: number;
}

/** Result of one budget check. */
export interface PixelBudgetReport {
  /** Total scaled sprite pixels across the set. */
  totalSpritePixels: number;
  /** Total capacity pixels (maxWidth × maxHeight × binCount). */
  capacityPixels: number;
  /** totalSpritePixels / capacityPixels (Infinity when capacity <= 0). */
  utilization: number;
  /** True when utilisation exceeds 1 (the set cannot fit the capacity). */
  exceeded: boolean;
  /** True when utilisation exceeds the configured threshold. */
  thresholdExceeded: boolean;
  /** Human-readable warning when `thresholdExceeded` is true. */
  message?: string;
}

/** Minimal sprite shape the budget check needs (works with PackSprite). */
export interface PixelBudgetSprite {
  width: number;
  height: number;
}

export function checkPixelBudget(
  sprites: readonly PixelBudgetSprite[],
  capacity: PixelBudgetCapacity,
  options: PixelBudgetOptions = {},
): PixelBudgetReport {
  let scale = options.scale ?? DEFAULT_SCALE;
  if (!Number.isFinite(scale)) scale = DEFAULT_SCALE;
  scale = Math.min(Math.max(scale, MIN_SCALE), MAX_SCALE);

  const threshold = options.threshold ?? 0.9;

  let totalSpritePixels = 0;
  for (const sprite of sprites) {
    if (!Number.isFinite(sprite.width) || !Number.isFinite(sprite.height)) continue;
    totalSpritePixels += scaleDimension(sprite.width, scale) * scaleDimension(sprite.height, scale);
  }

  const binCount = capacity.binCount ?? 1;
  const capacityPixels = capacity.maxWidth * capacity.maxHeight * binCount;
  const utilization = capacityPixels > 0 ? totalSpritePixels / capacityPixels : Number.POSITIVE_INFINITY;
  const exceeded = utilization > 1;
  const thresholdExceeded = utilization > threshold;

  const report: PixelBudgetReport = {
    totalSpritePixels,
    capacityPixels,
    utilization,
    exceeded,
    thresholdExceeded,
  };

  if (thresholdExceeded) {
    const percent = Math.round(utilization * 100);
    report.message =
      `Sprite pixels exceed ${(threshold * 100).toFixed(0)}% of atlas capacity ` +
      `(${totalSpritePixels.toLocaleString('en-US')} of ${capacityPixels.toLocaleString('en-US')} px, ${percent}%): ` +
      (exceeded
        ? 'the set does not fit the available bins — reduce scale, trim more, or allow more bins.'
        : 'packing large sets may hit memory limits — consider a larger atlas or more bins.');
  }

  return report;
}