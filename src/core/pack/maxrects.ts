/**
 * MaxRects layout (SPEC §5.1): wraps the `maxrects-packer` package (MIT,
 * zero runtime deps) — its `MaxRectsBin` engine for placement and its
 * multi-bin story for the "fewest bins that fit" goal (SPEC §2-J4).
 *
 * Multi-bin strategy (documented deviation from a plain `addArray` call):
 * the built-in packer greedily opens bins in placement order, which can use
 * more bins than necessary. To get closer to the fewest-bin goal we run a
 * deterministic fewest-bins-first-fit loop instead:
 *
 * 1. Compute a lower bound: ceil(total sprite area / bin area).
 * 2. For K = lower bound, lower bound + 1, … (window of `MAX_BIN_SEARCH`
 *    extra bins): run first-fit-decreasing (largest area first) over K fresh
 *    `MaxRectsBin`s. The first K that places every sprite wins; empty bins
 *    are pruned and bins re-indexed.
 * 3. If the window is exhausted (pathological inputs only), fall back to
 *    `MaxRectsPacker`'s built-in greedy multi-bin strategy, which always
 *    places everything; `usedFallback` is reported so the caller can emit a
 *    `multi-bin-fallback` warning.
 *
 * Bin logic is pinned to `PACKING_LOGIC.MAX_AREA` (minimise leftover free
 * area — the classic best-area-fit style) and bins grow content-tight
 * (`smart: true`, `pot: false`, SPEC §7.3: POT is not required). Input is
 * normalised by a total sort (area, largest side, name, input index), so the
 * same input order always yields byte-identical placements (SPEC §5.6).
 */

import {
  MaxRectsBin,
  MaxRectsPacker,
  PACKING_LOGIC,
  type IOption,
} from 'maxrects-packer';
import {
  compareByDecreasingArea,
  type ModePackOutput,
  type PackInputSprite,
} from './input';
import { type ResolvedPackOptions } from './options';
import type { PackBin, PackPlacement } from './types';

/** Extra bins tried beyond the area lower bound before falling back. */
const MAX_BIN_SEARCH = 32;

/** Result of the maxrects mode packer, including fallback telemetry. */
export interface MaxRectsOutput extends ModePackOutput {
  /** True when the fewest-bins search window was exhausted and the greedy
   *  built-in multi-bin strategy of maxrects-packer was used instead. */
  usedFallback: boolean;
}

/**
 * A rect handed to maxrects-packer. The packer mutates it in place: on
 * success it sets `x`, `y`, `rot` and swaps `width`/`height` when rotated
 * (so they become the footprint dims). A failed add leaves the object
 * untouched. `sourceWidth`/`sourceHeight`/`sourceIndex`/`name` are opaque
 * carrier fields the packer never touches, so a placement can be rebuilt
 * from the attempt alone in both the search and the fallback path.
 */
type PackAttempt = {
  name: string;
  width: number;
  height: number;
  sourceWidth: number;
  sourceHeight: number;
  sourceIndex?: number;
  x?: number;
  y?: number;
  rot?: boolean;
};

/** Pinned bin logic: minimise leftover free area (best-area-fit style). */
const BIN_LOGIC = PACKING_LOGIC.MAX_AREA;

export function packMaxRects(
  sprites: readonly PackInputSprite[],
  options: ResolvedPackOptions,
): MaxRectsOutput {
  if (sprites.length === 0) return { bins: [], overflow: [], usedFallback: false };

  const { maxWidth, maxHeight, padding, extrude, allowRotation, multiBin } = options;
  const gap = padding + extrude;

  // Deterministic total order: largest area first.
  const ordered = [...sprites].sort(compareByDecreasingArea);

  const binOptions: IOption = {
    smart: true, // grow bins to the smallest size that fits the content
    pot: false, // no power-of-two rounding
    square: false,
    allowRotation,
    border: 0,
    logic: BIN_LOGIC,
  };

  if (!multiBin) {
    return packSingleBin(ordered, maxWidth, maxHeight, gap, binOptions, extrude);
  }

  // Lower bound on the bin count: total sprite area vs. bin area.
  let totalArea = 0;
  for (const sprite of ordered) totalArea += sprite.width * sprite.height;
  const lowerBound = Math.max(1, Math.ceil(totalArea / (maxWidth * maxHeight)));

  for (let binCount = lowerBound; binCount <= lowerBound + MAX_BIN_SEARCH; binCount += 1) {
    const attempt = tryFitBins(ordered, binCount, maxWidth, maxHeight, gap, binOptions, extrude);
    if (attempt) return attempt;
  }

  // Fallback: maxrects-packer's built-in greedy multi-bin strategy.
  return packGreedyFallback(ordered, maxWidth, maxHeight, gap, binOptions, extrude);
}

/**
 * Single-bin mode: place as many sprites as fit into one bin (first-fit-
 * decreasing order); the rest overflow for the caller to report.
 */
function packSingleBin(
  ordered: readonly PackInputSprite[],
  maxWidth: number,
  maxHeight: number,
  gap: number,
  binOptions: IOption,
  extrude: number,
): MaxRectsOutput {
  const bin = new MaxRectsBin<PackAttempt>(maxWidth, maxHeight, gap, binOptions);
  const placements: PackPlacement[] = [];
  const overflow: PackInputSprite[] = [];
  for (const sprite of ordered) {
    const attempt = makeAttempt(sprite);
    if (bin.add(attempt) !== undefined) {
      placements.push(toPlacement(attempt, extrude));
    } else {
      overflow.push({ ...sprite });
    }
  }
  const bins: PackBin[] =
    placements.length > 0
      ? [{ index: 0, width: bin.width, height: bin.height, placements }]
      : [];
  return { bins, overflow, usedFallback: false };
}

/**
 * First-fit-decreasing over exactly `binCount` fresh bins. Returns packed
 * bins (empty ones pruned, re-indexed) when every sprite fits, else null.
 */
function tryFitBins(
  ordered: readonly PackInputSprite[],
  binCount: number,
  maxWidth: number,
  maxHeight: number,
  gap: number,
  binOptions: IOption,
  extrude: number,
): MaxRectsOutput | null {
  const slots: { bin: MaxRectsBin<PackAttempt>; placements: PackPlacement[] }[] = [];
  for (let i = 0; i < binCount; i += 1) {
    slots.push({
      bin: new MaxRectsBin<PackAttempt>(maxWidth, maxHeight, gap, binOptions),
      placements: [],
    });
  }

  for (const sprite of ordered) {
    let placed = false;
    for (const slot of slots) {
      const attempt = makeAttempt(sprite);
      if (slot.bin.add(attempt) !== undefined) {
        slot.placements.push(toPlacement(attempt, extrude));
        placed = true;
        break;
      }
    }
    if (!placed) return null; // this bin count cannot hold everything
  }

  // Prune bins that received nothing and re-index deterministically.
  const result: PackBin[] = [];
  for (const slot of slots) {
    if (slot.placements.length === 0) continue;
    result.push({
      index: result.length,
      width: slot.bin.width,
      height: slot.bin.height,
      placements: slot.placements,
    });
  }
  return { bins: result, overflow: [], usedFallback: false };
}

/**
 * Greedy fallback using `MaxRectsPacker`'s built-in multi-bin strategy:
 * first-fit across the bins that exist, opening a new bin when needed.
 */
function packGreedyFallback(
  ordered: readonly PackInputSprite[],
  maxWidth: number,
  maxHeight: number,
  gap: number,
  binOptions: IOption,
  extrude: number,
): MaxRectsOutput {
  const packer = new MaxRectsPacker<PackAttempt>(maxWidth, maxHeight, gap, binOptions);
  for (const sprite of ordered) {
    packer.add(makeAttempt(sprite));
  }
  const bins: PackBin[] = packer.bins.map((bin, index) => ({
    index,
    width: bin.width,
    height: bin.height,
    placements: bin.rects.map((rect) => toPlacement(rect, extrude)),
  }));
  return { bins, overflow: [], usedFallback: true };
}

function makeAttempt(sprite: PackInputSprite): PackAttempt {
  return {
    name: sprite.name,
    width: sprite.width,
    height: sprite.height,
    sourceWidth: sprite.width,
    sourceHeight: sprite.height,
    ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
  };
}

/**
 * Rebuild a placement from a successfully-packed attempt: `width`/`height`
 * are the post-rotation footprint dims, `sourceWidth`/`sourceHeight` the
 * pre-rotation sprite dims (SPEC §5.4), top-left `x`/`y` (SPEC §5.6).
 */
function toPlacement(attempt: PackAttempt, extrude: number): PackPlacement {
  return {
    name: attempt.name,
    x: attempt.x ?? 0,
    y: attempt.y ?? 0,
    width: attempt.width,
    height: attempt.height,
    rotated: attempt.rot === true,
    sourceWidth: attempt.sourceWidth,
    sourceHeight: attempt.sourceHeight,
    extrude,
    ...(attempt.sourceIndex === undefined ? {} : { sourceIndex: attempt.sourceIndex }),
  };
}