/**
 * Shelf layout (SPEC §5.1): first-fit-decreasing by height. Sprites are
 * processed tallest-first; each joins the first existing row whose remaining
 * width fits, otherwise a new equal-height row opens at the bottom of the
 * current bin. When no bin has vertical room left, a new bin starts (multi-
 * bin) or the sprite overflows (single-bin mode). Rows are separated by the
 * effective spacing (`padding + extrude`); sprites sit at the top of their
 * row band (SPEC §5.6).
 *
 * Deterministic: the sort order is total (height, width, name, input index)
 * and every scan runs in fixed order, so the same input always yields
 * byte-identical placements (SPEC §5.6).
 */

import {
  compareByDecreasingSize,
  type ModePackOutput,
  type PackInputSprite,
} from './input';
import { type ResolvedPackOptions } from './options';
import type { PackBin, PackPlacement } from './types';

/** A row of equal height inside one bin. */
interface ShelfRow {
  /** Y of the row band top within the bin. */
  y: number;
  /** Band height = tallest sprite in the row. */
  height: number;
  /** X where the next sprite in this row would be placed. */
  cursor: number;
  placements: PackPlacement[];
}

/** Mutable per-bin state while packing. */
interface ShelfBinState {
  rows: ShelfRow[];
  /** Bottom edge of the lowest row (= used bin height). */
  contentHeight: number;
}

export function packShelf(
  sprites: readonly PackInputSprite[],
  options: ResolvedPackOptions,
): ModePackOutput {
  if (sprites.length === 0) return { bins: [], overflow: [] };

  const { maxWidth, maxHeight, padding, extrude, multiBin } = options;
  const gap = padding + extrude;

  // First-fit-decreasing by height (SPEC §5.1), total deterministic order.
  const ordered = [...sprites].sort(compareByDecreasingSize);

  const bins: ShelfBinState[] = [];
  const overflow: PackInputSprite[] = [];

  for (const sprite of ordered) {
    // First fit across existing rows, top bin first, top row first.
    let placed = false;
    for (const bin of bins) {
      for (const row of bin.rows) {
        // Height always fits: the decreasing order guarantees this sprite is
        // no taller than any sprite already packed. Width decides the row.
        if (row.cursor + sprite.width > maxWidth) continue;
        row.placements.push(makePlacement(sprite, row.cursor, row.y, extrude));
        row.cursor += sprite.width + gap;
        placed = true;
        break;
      }
      if (placed) break;
    }
    if (placed) continue;

    // No existing row fits: open a new row at the bottom of the last bin,
    // or start a new bin when the last bin is vertically full. The opening
    // sprite always joins the fresh row at its left edge.
    if (bins.length === 0) {
      joinRow(openRow(bins, 0, sprite.height), sprite, gap, extrude);
      continue;
    }
    const last = bins[bins.length - 1];
    const newY = last.contentHeight + gap;
    if (newY + sprite.height <= maxHeight) {
      joinRow(openRow(bins, bins.length - 1, sprite.height, newY), sprite, gap, extrude);
      continue;
    }
    if (multiBin) {
      joinRow(openRow(bins, bins.length, sprite.height, 0), sprite, gap, extrude);
      continue;
    }
    overflow.push(sprite);
  }

  const packed: PackBin[] = bins.map((bin, index) => ({
    index,
    width: widestRowWidth(bin, gap),
    height: bin.contentHeight,
    placements: bin.rows.flatMap((row) => row.placements),
  }));

  return { bins: packed, overflow };
}

/**
 * Append a fresh equal-height row to the given bin position and return it,
 * so the caller can place the opening sprite into the new row.
 */
function openRow(
  bins: ShelfBinState[],
  binPosition: number,
  rowHeight: number,
  y = 0,
): ShelfRow {
  while (bins.length <= binPosition) {
    bins.push({ rows: [], contentHeight: 0 });
  }
  const bin = bins[binPosition];
  const row: ShelfRow = { y, height: rowHeight, cursor: 0, placements: [] };
  bin.rows.push(row);
  bin.contentHeight = y + rowHeight;
  return row;
}

/** Place a sprite at the left edge of a freshly opened row. */
function joinRow(row: ShelfRow, sprite: PackInputSprite, gap: number, extrude: number): void {
  row.placements.push(makePlacement(sprite, 0, row.y, extrude));
  row.cursor = sprite.width + gap;
}

/** Used width of a bin = widest row (trailing gap excluded). */
function widestRowWidth(bin: ShelfBinState, gap: number): number {
  let width = 0;
  for (const row of bin.rows) {
    // Each placed sprite advanced the cursor by width + gap; the row's used
    // width excludes the one trailing gap.
    const rowWidth = row.cursor - gap;
    if (rowWidth > width) width = rowWidth;
  }
  return width;
}

function makePlacement(
  sprite: PackInputSprite,
  x: number,
  y: number,
  extrude: number,
): PackPlacement {
  return {
    name: sprite.name,
    x,
    y,
    width: sprite.width,
    height: sprite.height,
    rotated: false,
    sourceWidth: sprite.width,
    sourceHeight: sprite.height,
    extrude,
    ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
  };
}