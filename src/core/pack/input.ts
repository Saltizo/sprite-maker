/**
 * Internal representation of validated, scaled sprites handed to the mode
 * packers. Kept separate from the public `PackSprite` so the mode modules
 * never re-validate input or re-apply scale.
 */

import type { PackBin } from './types';

/** A sprite that passed validation, with dimensions already scaled. */
export interface PackInputSprite {
  name: string;
  /** Scaled width in pixels (>= 1). */
  width: number;
  /** Scaled height in pixels (>= 1). */
  height: number;
  /** Echoed onto the placement when provided. */
  sourceIndex?: number;
}

/** Result of one mode packer: packed bins plus sprites that overflowed. */
export interface ModePackOutput {
  /** Packed bins (empty when nothing fit). */
  bins: PackBin[];
  /**
   * Sprites that could not be placed because the multi-bin allowance was
   * exhausted (single-bin mode). Oversized and invalid sprites are
   * pre-filtered by the caller and never appear here.
   */
  overflow: PackInputSprite[];
}

/**
 * Deterministic total order for shelf packing: tallest first, then widest
 * first, then name, then original input index. The index tie-break makes
 * the order total even for fully identical sprites, so the same input order
 * always yields byte-identical layouts (SPEC §5.6).
 */
export function compareByDecreasingSize(a: PackInputSprite, b: PackInputSprite): number {
  const byHeight = b.height - a.height;
  if (byHeight !== 0) return byHeight;
  const byWidth = b.width - a.width;
  if (byWidth !== 0) return byWidth;
  const byName = a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  if (byName !== 0) return byName;
  return (a.sourceIndex ?? 0) - (b.sourceIndex ?? 0);
}

/**
 * Deterministic total order for maxrects packing: largest area first, then
 * largest side, then name, then original input index (same tie-break rules
 * as shelf). Matches the MAX_AREA bin logic pinned for the maxrects packer.
 */
export function compareByDecreasingArea(a: PackInputSprite, b: PackInputSprite): number {
  const byArea = b.width * b.height - a.width * a.height;
  if (byArea !== 0) return byArea;
  const aMax = Math.max(a.width, a.height);
  const bMax = Math.max(b.width, b.height);
  if (bMax !== aMax) return bMax - aMax;
  const byName = a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  if (byName !== 0) return byName;
  return (a.sourceIndex ?? 0) - (b.sourceIndex ?? 0);
}