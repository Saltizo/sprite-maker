/**
 * Memory-pressure heuristic (SPEC §2-J6 / §7.6): when the imported sprite
 * set approaches atlas or browser memory limits, the UI shows a dismissable
 * warning banner suggesting a smaller atlas size or multi-bin packing.
 *
 * Pure + injectable thresholds so the trigger logic is unit-testable.
 * Builds on the WP3 `checkPixelBudget` core helper plus a simple
 * total-pixels-vs-capacity estimate of the packed raw RGBA footprint.
 */

import { checkPixelBudget, type PixelBudgetReport } from '../../core/pack/budget';
import type { SpriteEntry } from './types';

/**
 * Heuristic ceiling for the raw RGBA texture footprint (SPEC §7.6: a 4096²
 * RGBA atlas is 64 MB raw; beyond a few hundred MB mobile browsers start
 * struggling). Injected via options in tests.
 */
export const DEFAULT_MEMORY_WARN_BYTES = 256 * 1024 * 1024;

/** Fraction of one bin's capacity that counts as "approaching" (SPEC §4). */
export const DEFAULT_MEMORY_THRESHOLD = 0.9;

/** The trigger result surfaced by the banner. */
export interface MemoryPressureWarning {
  /** Banner text, including the actionable suggestion. */
  message: string;
  /** total scaled sprite pixels / single-bin capacity pixels. */
  utilization: number;
  /** Estimated raw RGBA bytes for the packed set (bins × capacity × 4). */
  estimatedRawBytes: number;
  /** Rough bin count the estimate assumes. */
  estimatedBins: number;
}

/** Options for `computeMemoryPressureWarning` (tests / tuning). */
export interface MemoryPressureOptions {
  /** Warn when the estimated raw bytes exceed this (default 256 MB). */
  warnBytes?: number;
  /** Utilisation of one bin that counts as "approaching" (default 0.9). */
  threshold?: number;
}

/** Settings subset the heuristic needs. */
export interface MemoryPressureSettings {
  maxWidth: number;
  maxHeight: number;
  multiBin: boolean;
  scale: number;
}

/** Format bytes for the banner text (same rules as the stats readout). */
function formatMemory(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.round(bytes / 1024)} KB`;
}

/** Entries that contribute pixels: included, non-error, decoded dimensions. */
function pixelContributors(entries: readonly SpriteEntry[]): SpriteEntry[] {
  return entries.filter(
    (entry) =>
      entry.included &&
      entry.status !== 'error' &&
      entry.width !== undefined &&
      entry.height !== undefined,
  );
}

/**
 * Compute the memory-pressure warning for the current sprite set, or `null`
 * when the set is comfortably within limits. Trigger conditions:
 *
 * 1. single-bin (multi-bin off) and the set exceeds the utilisation
 *    threshold — it is approaching (or over) what one atlas can hold;
 * 2. the estimated raw RGBA footprint (rough bin count × capacity × 4
 *    bytes) exceeds the memory ceiling, regardless of multi-bin.
 */
export function computeMemoryPressureWarning(
  entries: readonly SpriteEntry[],
  settings: MemoryPressureSettings,
  options: MemoryPressureOptions = {},
): MemoryPressureWarning | null {
  const sprites = pixelContributors(entries);
  if (sprites.length === 0) return null;

  const capacityPixels = settings.maxWidth * settings.maxHeight;
  if (capacityPixels <= 0) return null;

  const report: PixelBudgetReport = checkPixelBudget(
    sprites.map((entry) => ({ width: entry.width ?? 0, height: entry.height ?? 0 })),
    { maxWidth: settings.maxWidth, maxHeight: settings.maxHeight },
    { scale: settings.scale, threshold: options.threshold ?? DEFAULT_MEMORY_THRESHOLD },
  );

  // Rough lower bound on bins: total sprite pixels over one bin's capacity.
  const estimatedBins = Math.max(1, Math.ceil(report.totalSpritePixels / capacityPixels));
  const estimatedRawBytes = estimatedBins * capacityPixels * 4;

  const warnBytes = options.warnBytes ?? DEFAULT_MEMORY_WARN_BYTES;
  const dims = `${settings.maxWidth}×${settings.maxHeight}`;

  if (!settings.multiBin && report.thresholdExceeded) {
    return {
      message:
        `Sprite pixels use ${Math.round(report.utilization * 100)}% of the ${dims} atlas ` +
        `(${formatMemory(report.totalSpritePixels * 4)} raw). ` +
        (report.exceeded
          ? `The set does not fit one bin — reduce scale, trim more, or enable multi-bin.`
          : `You are approaching the limit — consider a larger atlas size or enabling multi-bin.`),
      utilization: report.utilization,
      estimatedRawBytes,
      estimatedBins,
    };
  }

  if (estimatedRawBytes > warnBytes) {
    const suggestion = settings.multiBin
      ? 'consider a smaller atlas size, or scale the sprites down'
      : 'consider a smaller atlas size or multi-bin packing';
    return {
      message:
        `This set needs about ${estimatedBins} bin${estimatedBins === 1 ? '' : 's'} of ${dims} ` +
        `(~${formatMemory(estimatedRawBytes)} of raw RGBA texture memory). Browsers can hit memory ` +
        `limits near this size — ${suggestion}.`,
      utilization: report.utilization,
      estimatedRawBytes,
      estimatedBins,
    };
  }

  return null;
}

/** The §4 pixel-budget notice surfaced by the banner (WP7). */
export interface PixelBudgetNotice {
  /** Human-readable warning (includes the utilisation figure). */
  message: string;
  /** total scaled sprite pixels / single-bin capacity pixels. */
  utilization: number;
  totalSpritePixels: number;
  capacityPixels: number;
}

/**
 * WP7 budget-warning surfacing (SPEC §4, per `checkPixelBudget`'s mandate
 * that WP5/WP7 surface the report in the UI): fires whenever the set exceeds
 * the utilisation threshold — *including* multi-bin sets, which the
 * memory-pressure heuristic above intentionally stays quiet about (it only
 * reacts to single-bin approach or the raw-memory ceiling). The banner
 * renders this only when no stronger memory-pressure warning applies, so
 * the two never duplicate each other.
 */
export function computePixelBudgetNotice(
  entries: readonly SpriteEntry[],
  settings: MemoryPressureSettings,
  options: MemoryPressureOptions = {},
): PixelBudgetNotice | null {
  const sprites = pixelContributors(entries);
  if (sprites.length === 0) return null;

  const capacityPixels = settings.maxWidth * settings.maxHeight;
  if (capacityPixels <= 0) return null;

  const report: PixelBudgetReport = checkPixelBudget(
    sprites.map((entry) => ({ width: entry.width ?? 0, height: entry.height ?? 0 })),
    { maxWidth: settings.maxWidth, maxHeight: settings.maxHeight },
    { scale: settings.scale, threshold: options.threshold ?? DEFAULT_MEMORY_THRESHOLD },
  );

  if (!report.thresholdExceeded || !report.message) return null;

  const advice = settings.multiBin
    ? ' Multi-bin packing spreads the set across atlases — consider a larger atlas size or scaling down to keep individual bins comfortable.'
    : ' Enable multi-bin packing, reduce scale, or raise the atlas size to spread the set out.';

  return {
    message: report.message + advice,
    utilization: report.utilization,
    totalSpritePixels: report.totalSpritePixels,
    capacityPixels: report.capacityPixels,
  };
}
