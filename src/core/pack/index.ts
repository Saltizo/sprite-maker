/**
 * sprite-maker packing core (SPEC §5) — the single deterministic packer API.
 *
 * `packSprites(sprites, options)` exposes the three layout modes (grid,
 * shelf, maxrects) behind one entry point and returns pure data: WP4 renders
 * each bin and emits TexturePacker-style frame entries from it (SPEC §6.2),
 * WP5/WP7 surface warnings and the pixel-budget report.
 *
 * Framework-free (SPEC §8.3): no DOM, no timers, no React — deterministic
 * iteration order everywhere so the same input order + settings always
 * produce byte-identical output (SPEC §5.6).
 */

import { packGrid } from './grid';
import { type ModePackOutput, type PackInputSprite } from './input';
import { packMaxRects, type MaxRectsOutput } from './maxrects';
import { resolvePackOptions, scaleDimension } from './options';
import { packShelf } from './shelf';
import {
  type PackBin,
  type PackOptions,
  type PackResult,
  type PackSprite,
  type PackUnplaced,
  type PackWarning,
} from './types';

export { checkPixelBudget } from './budget';
export type {
  PixelBudgetCapacity,
  PixelBudgetOptions,
  PixelBudgetReport,
  PixelBudgetSprite,
} from './budget';
export { packGrid } from './grid';
export { packShelf } from './shelf';
export { packMaxRects } from './maxrects';
export type { MaxRectsOutput } from './maxrects';
export {
  DEFAULT_PADDING,
  DEFAULT_SCALE,
  MAX_EXTRUDE,
  MAX_SCALE,
  MIN_EXTRUDE,
  MIN_SCALE,
} from './types';
export type {
  PackBin,
  PackLayoutMode,
  PackOptions,
  PackPlacement,
  PackResult,
  PackSprite,
  PackUnplaced,
  PackUnplacedReason,
  PackWarning,
  PackWarningCode,
} from './types';

/**
 * Pack `sprites` into bins according to `options.mode`. Pure and
 * deterministic: identical input order + settings yield byte-identical
 * results (SPEC §5.6). Throws `RangeError` only for programmer errors
 * (unknown mode, unusable bin size); every user-tunable problem is clamped
 * or reported via `warnings` instead.
 */
export function packSprites(
  sprites: readonly PackSprite[],
  options: PackOptions,
): PackResult {
  const warnings: PackWarning[] = [];
  const resolved = resolvePackOptions(options, warnings);
  const { mode, allowRotation, scale } = resolved;

  // Rotation is a maxrects feature (SPEC §5.4); grid/shelf ignore it.
  if (allowRotation && mode !== 'maxrects') {
    warnings.push({
      code: 'rotation-mode-ignored',
      message: `allowRotation has no effect in "${mode}" mode; only maxrects supports 90° rotation (SPEC §5.4)`,
    });
  }

  // Validate + scale (SPEC §5.6). Invalid sprites never abort the batch
  // (SPEC §4): they are reported and excluded.
  const unplaced: PackUnplaced[] = [];
  const packable: PackInputSprite[] = [];
  const invalidNames: string[] = [];
  for (const sprite of sprites) {
    const nameOk = typeof sprite.name === 'string' && sprite.name.length > 0;
    const dimsOk =
      Number.isFinite(sprite.width) &&
      Number.isFinite(sprite.height) &&
      sprite.width >= 1 &&
      sprite.height >= 1;
    if (!nameOk || !dimsOk) {
      invalidNames.push(String(sprite.name ?? '(unnamed)'));
      unplaced.push({
        name: String(sprite.name ?? '(unnamed)'),
        reason: 'invalid',
        ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
      });
      continue;
    }
    packable.push({
      name: sprite.name,
      width: scaleDimension(sprite.width, scale),
      height: scaleDimension(sprite.height, scale),
      ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
    });
  }
  if (invalidNames.length > 0) {
    warnings.push({
      code: 'invalid-sprite',
      message: `${invalidNames.length} sprite(s) had invalid names or dimensions and were skipped`,
      names: invalidNames,
    });
  }

  if (packable.length === 0) {
    warnings.push({
      code: 'no-sprites',
      message: 'nothing to pack: the sprite set is empty or entirely invalid',
    });
    return assembleResult(resolved, [], unplaced, warnings);
  }

  // Pre-filter sprites that can never fit a bin (SPEC §5.1 oversized cases).
  const { packable: fitting, oversized } = filterOversized(packable, resolved);
  if (oversized.length > 0) {
    warnings.push({
      code: 'oversized-sprite',
      message: `${oversized.length} sprite(s) exceed the bin dimensions and were left unplaced`,
      names: oversized.map((sprite) => sprite.name),
    });
    for (const sprite of oversized) {
      unplaced.push({
        name: sprite.name,
        reason: 'oversized',
        ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
      });
    }
  }

  if (fitting.length === 0) {
    return assembleResult(resolved, [], unplaced, warnings);
  }

  // Dispatch to the mode packer.
  let output: ModePackOutput;
  let usedFallback = false;
  switch (mode) {
    case 'grid':
      output = packGrid(fitting, resolved);
      break;
    case 'shelf':
      output = packShelf(fitting, resolved);
      break;
    case 'maxrects': {
      const maxRects: MaxRectsOutput = packMaxRects(fitting, resolved);
      output = maxRects;
      usedFallback = maxRects.usedFallback;
      break;
    }
  }

  if (usedFallback) {
    warnings.push({
      code: 'multi-bin-fallback',
      message:
        'the fewest-bins search window was exhausted; maxrects-packer\'s greedy multi-bin strategy was used instead (more bins than strictly necessary)',
    });
  }

  // Single-bin overflow (SPEC §2-J4: multi-bin off means one bin only).
  if (output.overflow.length > 0) {
    warnings.push({
      code: 'single-bin-overflow',
      message: `${output.overflow.length} sprite(s) did not fit the single-bin limit and were left unplaced`,
      names: output.overflow.map((sprite) => sprite.name),
    });
    for (const sprite of output.overflow) {
      unplaced.push({
        name: sprite.name,
        reason: 'overflow',
        ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
      });
    }
  }

  return assembleResult(resolved, output.bins, unplaced, warnings);
}

/** Sprites that can never fit a `maxWidth`×`maxHeight` bin, per mode. */
function filterOversized(
  packable: readonly PackInputSprite[],
  resolved: ReturnType<typeof resolvePackOptions>,
): { packable: PackInputSprite[]; oversized: PackInputSprite[] } {
  const { mode, maxWidth, maxHeight, allowRotation } = resolved;
  const fitting: PackInputSprite[] = [];
  const oversized: PackInputSprite[] = [];
  for (const sprite of packable) {
    let fits: boolean;
    if (mode === 'maxrects') {
      // Fits as-is, or (when allowed) rotated 90° CW.
      fits =
        (sprite.width <= maxWidth && sprite.height <= maxHeight) ||
        (allowRotation && sprite.width <= maxHeight && sprite.height <= maxWidth);
    } else {
      // Grid cells and shelf row bands must fit in both dimensions.
      fits = sprite.width <= maxWidth && sprite.height <= maxHeight;
    }
    (fits ? fitting : oversized).push(sprite);
  }
  return { packable: fitting, oversized };
}

function assembleResult(
  resolved: ReturnType<typeof resolvePackOptions>,
  bins: PackBin[],
  unplaced: PackUnplaced[],
  warnings: PackWarning[],
): PackResult {
  return {
    mode: resolved.mode,
    bins,
    unplaced,
    warnings,
    padding: resolved.padding,
    extrude: resolved.extrude,
    scale: resolved.scale,
    nearestNeighbour: resolved.nearestNeighbour,
    allowRotation: resolved.allowRotation,
  };
}