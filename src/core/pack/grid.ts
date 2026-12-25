/**
 * Grid layout (SPEC §5.1): uniform cells sized to the largest sprite plus
 * the effective spacing (`padding + extrude`). Cells are filled in input
 * order, row-major, wrapping into new bins when a bin is full (multi-bin).
 * Sprites sit top-left within their cell (SPEC §5.6).
 *
 * Deterministic: cell geometry derives from input dimensions only, and the
 * input order fixes cell assignment, so the same input always yields
 * byte-identical placements (SPEC §5.6).
 */

import { type ModePackOutput, type PackInputSprite } from './input';
import { type ResolvedPackOptions } from './options';
import type { PackBin, PackPlacement } from './types';

export function packGrid(
  sprites: readonly PackInputSprite[],
  options: ResolvedPackOptions,
): ModePackOutput {
  if (sprites.length === 0) return { bins: [], overflow: [] };

  const { maxWidth, maxHeight, padding, extrude, multiBin } = options;
  const gap = padding + extrude;

  // Uniform cell sized to the largest sprite + spacing (SPEC §5.1).
  let maxW = 0;
  let maxH = 0;
  for (const sprite of sprites) {
    if (sprite.width > maxW) maxW = sprite.width;
    if (sprite.height > maxH) maxH = sprite.height;
  }
  const cellW = maxW + gap;
  const cellH = maxH + gap;

  // Columns/rows per bin. The trailing spacing of the last cell in a row or
  // column is not part of the used extent, so the usable span is
  // maxWidth + gap (matches maxrects' content-tight bin sizing). Oversized
  // sprites are pre-filtered by the caller, guaranteeing cols/rows >= 1.
  const cols = Math.floor((maxWidth + gap) / cellW);
  const rows = Math.floor((maxHeight + gap) / cellH);
  const cellsPerBin = cols * rows;

  const binCount = multiBin ? Math.ceil(sprites.length / cellsPerBin) : 1;

  const bins: PackBin[] = [];
  let cursor = 0; // index of the next sprite in input order

  for (let binIndex = 0; cursor < sprites.length && binIndex < binCount; binIndex += 1) {
    const used = Math.min(sprites.length - cursor, cellsPerBin);
    const placements: PackPlacement[] = [];
    for (let i = 0; i < used; i += 1) {
      const sprite = sprites[cursor + i];
      const col = i % cols;
      const row = Math.floor(i / cols);
      placements.push({
        name: sprite.name,
        // Top-left within the cell (SPEC §5.6); no rotation in grid mode.
        x: col * cellW,
        y: row * cellH,
        width: sprite.width,
        height: sprite.height,
        rotated: false,
        sourceWidth: sprite.width,
        sourceHeight: sprite.height,
        extrude,
        ...(sprite.sourceIndex === undefined ? {} : { sourceIndex: sprite.sourceIndex }),
      });
    }
    cursor += used;

    const usedCols = Math.min(cols, used);
    const usedRows = Math.ceil(used / cols);
    bins.push({
      index: binIndex,
      width: usedCols * cellW - gap,
      height: usedRows * cellH - gap,
      placements,
    });
  }

  // Sprites left over can only occur in single-bin mode (binCount = 1).
  const overflow: PackInputSprite[] = [];
  for (let i = cursor; i < sprites.length; i += 1) overflow.push(sprites[i]);

  return { bins, overflow };
}