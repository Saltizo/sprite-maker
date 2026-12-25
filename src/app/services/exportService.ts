/**
 * Export service (SPEC §6.4): assemble the ZIP bundle (atlas images + JSON
 * metadata + generated README) with JSZip. JSZip is dynamically imported so
 * it stays out of the initial bundle (SPEC §7.6).
 *
 * ZIP contents options (SPEC §3 Output / §6.4): the JSON Hash/Array choices
 * flow through the pack output (each atlas carries exactly the selected
 * schemas), the engine preset selects the README wiring snippet (SPEC
 * §2-J3), `includeReadme` toggles the generated README.md, and
 * `zipIncludeImages` toggles the atlas image files.
 */

import type { PackAtlasOutput } from '../../core/pack-client';
import type { ZipBundlePart } from '../../core/export/zip';
import { getEnginePreset, type EnginePresetId } from '../../core/export/presets';

export interface ExportZipResult {
  blob: Blob;
  /** Number of files placed in the bundle (images + JSON + README). */
  fileCount: number;
}

/** ZIP contents options for `buildAtlasZip`. */
export interface BuildAtlasZipOptions {
  /** Engine preset whose README wiring snippet leads the bundle README. */
  enginePresetId?: EnginePresetId;
  /** Include the generated README.md (ZIP contents option); default true. */
  includeReadme?: boolean;
  /** Include the atlas image file(s) (ZIP contents option); default true. */
  zipIncludeImages?: boolean;
}

/** Build the export ZIP for one pack output. */
export async function buildAtlasZip(
  output: PackAtlasOutput,
  options: BuildAtlasZipOptions = {},
): Promise<ExportZipResult> {
  const { buildExportZip, generateReadme } = await import('../../core/export/zip');

  const parts: ZipBundlePart[] = [];
  const includeImages = options.zipIncludeImages !== false;
  for (const atlas of output.atlases) {
    if (includeImages) {
      parts.push({ name: atlas.imageName, data: atlas.image });
    }
    if (atlas.hashJsonName && atlas.hashJson !== undefined) {
      parts.push({ name: atlas.hashJsonName, data: atlas.hashJson });
    }
    if (atlas.arrayJsonName && atlas.arrayJson !== undefined) {
      parts.push({ name: atlas.arrayJsonName, data: atlas.arrayJson });
    }
  }

  if (options.includeReadme !== false) {
    const sprites = output.pack.bins.reduce(
      (sum, bin) => sum + bin.placements.length,
      0,
    );

    // Engine preset → README wiring snippet (SPEC §2-J3). `presets.ts` is
    // tiny pure data (already in the main chunk via the top bar), so it is
    // imported statically; only JSZip itself stays lazy.
    let engine: { label: string; body: string } | undefined;
    if (options.enginePresetId) {
      const preset = getEnginePreset(options.enginePresetId);
      engine = { label: preset.label, body: preset.readmeBody };
    }

    const readme = generateReadme({
      bins: output.pack.bins.length,
      sprites,
      mode: output.pack.mode,
      padding: output.pack.padding,
      extrude: output.pack.extrude,
      scale: output.pack.scale,
      allowRotation: output.pack.allowRotation,
      imageFormat: output.atlases[0]?.imageName.split('.').pop() ?? 'png',
      engine,
    });
    parts.push({ name: 'README.md', data: readme });
  }

  const blob = await buildExportZip(parts);
  return { blob, fileCount: parts.length };
}
