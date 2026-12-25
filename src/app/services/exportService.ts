/**
 * Export service (SPEC §6.4): assemble the ZIP bundle (atlas images + JSON
 * metadata + generated README) with JSZip. JSZip is dynamically imported so
 * it stays out of the initial bundle (SPEC §7.6).
 */

import type { PackAtlasOutput } from '../../core/pack-client';
import type { ZipBundlePart } from '../../core/export/zip';

export interface ExportZipResult {
  blob: Blob;
  /** Number of files placed in the bundle (images + JSON + README). */
  fileCount: number;
}

/** Build the export ZIP for one pack output. */
export async function buildAtlasZip(output: PackAtlasOutput): Promise<ExportZipResult> {
  const { buildExportZip, generateReadme } = await import('../../core/export/zip');

  const parts: ZipBundlePart[] = [];
  for (const atlas of output.atlases) {
    parts.push({ name: atlas.imageName, data: atlas.image });
    if (atlas.hashJsonName && atlas.hashJson !== undefined) {
      parts.push({ name: atlas.hashJsonName, data: atlas.hashJson });
    }
    if (atlas.arrayJsonName && atlas.arrayJson !== undefined) {
      parts.push({ name: atlas.arrayJsonName, data: atlas.arrayJson });
    }
  }

  const sprites = output.pack.bins.reduce(
    (sum, bin) => sum + bin.placements.length,
    0,
  );
  const readme = generateReadme({
    bins: output.pack.bins.length,
    sprites,
    mode: output.pack.mode,
    padding: output.pack.padding,
    extrude: output.pack.extrude,
    scale: output.pack.scale,
    allowRotation: output.pack.allowRotation,
    imageFormat: output.atlases[0]?.imageName.split('.').pop() ?? 'png',
  });
  parts.push({ name: 'README.md', data: readme });

  const blob = await buildExportZip(parts);
  return { blob, fileCount: parts.length };
}
