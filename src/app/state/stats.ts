/**
 * Atlas stats readout helpers (SPEC §3 center pane: atlas dimensions,
 * sprite count, occupancy %, estimated raw memory). Pure functions over
 * pack output so they are unit-testable.
 */

import type { PackAtlasOutput } from '../../core/pack-client';

export interface AtlasBinStat {
  /** Atlas image file name (e.g. `atlas-1.png`). */
  imageName: string;
  width: number;
  height: number;
  /** Placed sprite area / bin area, 0–100 with one decimal. */
  occupancyPct: number;
}

export interface AtlasStats {
  binCount: number;
  bins: AtlasBinStat[];
  /** Total placed sprites across all bins. */
  spriteCount: number;
  /** Sprites the packer could not place (overflow/oversized). */
  unplacedCount: number;
  /** Aggregate occupancy across all bins, 0–100 with one decimal. */
  occupancyPct: number;
  /** Raw RGBA memory of all atlas bins (width × height × 4 bytes each). */
  rawMemoryBytes: number;
}

/** One decimal place, stable formatting for the UI + tests. */
function pct(value: number): number {
  return Math.round(value * 10) / 10;
}

export function computeAtlasStats(output: PackAtlasOutput): AtlasStats {
  const bins = output.pack.bins.map((bin) => {
    const placedArea = bin.placements.reduce(
      (sum, placement) => sum + placement.width * placement.height,
      0,
    );
    const binArea = bin.width * bin.height;
    return {
      imageName: findAtlasName(output, bin.index),
      width: bin.width,
      height: bin.height,
      occupancyPct: binArea > 0 ? pct((placedArea / binArea) * 100) : 0,
    };
  });

  // Occupancy uses the encoded atlas images' real extents (what ships);
  // fall back to bin extents when no encoded atlases exist yet.
  let spriteArea = 0;
  let atlasArea = 0;
  for (const bin of output.pack.bins) {
    for (const placement of bin.placements) {
      spriteArea += placement.width * placement.height;
    }
    const atlas = output.atlases[bin.index];
    const width = atlas?.width ?? bin.width;
    const height = atlas?.height ?? bin.height;
    atlasArea += width * height;
  }

  const rawMemoryBytes = output.atlases.reduce(
    (sum, atlas) => sum + atlas.width * atlas.height * 4,
    0,
  );

  return {
    binCount: output.pack.bins.length,
    bins,
    spriteCount: output.pack.bins.reduce((sum, bin) => sum + bin.placements.length, 0),
    unplacedCount: output.pack.unplaced.length,
    occupancyPct: atlasArea > 0 ? pct((spriteArea / atlasArea) * 100) : 0,
    rawMemoryBytes,
  };
}

function findAtlasName(output: PackAtlasOutput, binIndex: number): string {
  return output.atlases[binIndex]?.imageName ?? `atlas-${binIndex + 1}`;
}

/** Human-readable byte size (KB/MB), used by the stats readout. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
