/**
 * WP4 export unit tests (SPEC §6): TexturePacker-compatible JSON Hash/Array
 * writers (field-for-field against the SPEC §6.2 example, golden-filed),
 * the JSZip bundle with generated README, and project JSON save/load
 * (settings + file list, names/dimensions only, pixel-like fields rejected).
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import {
  buildJsonArray,
  buildJsonFrame,
  buildJsonHash,
  serializeAtlasJson,
  type AtlasJsonMeta,
} from '../../src/core/export/json';
import {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  ProjectJsonError,
  createProjectDocument,
  parseProjectJson,
  stringifyProject,
  type ProjectDocument,
  type ProjectSettings,
} from '../../src/core/export/project';
import {
  buildExportZip,
  generateReadme,
  type ReadmeInfo,
} from '../../src/core/export/zip';
import { getEnginePreset } from '../../src/core/export/presets';
import { buildAtlasZip } from '../../src/app/services/exportService';
import type { PackAtlasOutput } from '../../src/core/pack-client';
import type { PackPlacement } from '../../src/core/pack';
import type { TrimInfo } from '../../src/core/trim';

const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';
const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'render-golden');

/* ------------------------------------------------------------------ */
/* SPEC §6.2 example inputs                                            */
/* ------------------------------------------------------------------ */

/** The exact example from SPEC §6.2 (hero_idle_0 in atlas.png). */
const SPEC_EXAMPLE_PLACEMENT: PackPlacement = {
  name: 'hero_idle_0',
  x: 2,
  y: 2,
  width: 64,
  height: 62,
  rotated: false,
  sourceWidth: 64,
  sourceHeight: 62,
  extrude: 0,
  sourceIndex: 0,
};

const SPEC_EXAMPLE_TRIM: TrimInfo = {
  rect: { x: 0, y: 1, w: 64, h: 62 },
  trimmed: true,
  sourceWidth: 64,
  sourceHeight: 64,
};

const SPEC_EXAMPLE_META: AtlasJsonMeta = {
  image: 'atlas.png',
  width: 1024,
  height: 1024,
  scale: 1,
};

function specExampleHash() {
  return buildJsonHash([SPEC_EXAMPLE_PLACEMENT], [
    { trim: SPEC_EXAMPLE_TRIM, fileName: 'hero_idle_0.png' },
  ], SPEC_EXAMPLE_META);
}

function specExampleArray() {
  return buildJsonArray([SPEC_EXAMPLE_PLACEMENT], [
    { trim: SPEC_EXAMPLE_TRIM, fileName: 'hero_idle_0.png' },
  ], SPEC_EXAMPLE_META);
}

describe('JSON writers match SPEC §6.2 field-for-field (golden)', () => {
  const hashPath = join(GOLDEN_DIR, 'spec-example-hash.json');
  const arrayPath = join(GOLDEN_DIR, 'spec-example-array.json');

  it('JSON Hash document', () => {
    const serialized = serializeAtlasJson(specExampleHash());
    if (UPDATE_GOLDEN) {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      writeFileSync(hashPath, `${serialized}\n`, 'utf8');
      return;
    }
    // Field-for-field against the committed golden (which is the SPEC §6.2
    // example): every key, value and nesting level must match.
    const golden = JSON.parse(readFileSync(hashPath, 'utf8')) as Record<string, unknown>;
    const actual = JSON.parse(serialized) as Record<string, unknown>;
    expect(actual).toEqual(golden);
    // Spot-check the normative fields explicitly.
    const frames = golden['frames'] as Record<string, Record<string, unknown>>;
    const frame = frames['hero_idle_0'];
    expect(frame['frame']).toEqual({ x: 2, y: 2, w: 64, h: 62 });
    expect(frame['rotated']).toBe(false);
    expect(frame['trimmed']).toBe(true);
    expect(frame['spriteSourceSize']).toEqual({ x: 0, y: 1, w: 64, h: 62 });
    expect(frame['sourceSize']).toEqual({ w: 64, h: 64 });
    expect(golden['meta']).toEqual({
      app: 'sprite-maker',
      version: '1',
      image: 'atlas.png',
      format: 'RGBA8888',
      size: { w: 1024, h: 1024 },
      scale: 1,
    });
  });

  it('JSON Array document', () => {
    const serialized = serializeAtlasJson(specExampleArray());
    if (UPDATE_GOLDEN) {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      writeFileSync(arrayPath, `${serialized}\n`, 'utf8');
      return;
    }
    const golden = JSON.parse(readFileSync(arrayPath, 'utf8')) as Array<Record<string, unknown>>;
    const actual = JSON.parse(serialized) as Array<Record<string, unknown>>;
    expect(actual).toEqual(golden);
    expect(actual[0]['filename']).toBe('hero_idle_0.png');
    expect(actual[0]['frame']).toEqual({ x: 2, y: 2, w: 64, h: 62 });
  });

  it('frame w/h are PRE-rotation dims; rotated entries swap in consumers', () => {
    // 6×4 sprite rotated 90° CW: footprint 4×6, frame stays 6×4 (SPEC §5.4).
    const rotated: PackPlacement = {
      name: 'plank',
      x: 0,
      y: 0,
      width: 4,
      height: 6,
      rotated: true,
      sourceWidth: 6,
      sourceHeight: 4,
      extrude: 0,
      sourceIndex: 0,
    };
    const frame = buildJsonFrame(rotated, undefined, SPEC_EXAMPLE_META);
    expect(frame.frame).toEqual({ x: 0, y: 0, w: 6, h: 4 });
    expect(frame.rotated).toBe(true);
    // No trim info: treated as untrimmed, zero offset.
    expect(frame.trimmed).toBe(false);
    expect(frame.spriteSourceSize).toEqual({ x: 0, y: 0, w: 6, h: 4 });
  });

  it('sourceSize follows the packer scale rule (max(1, round(dim*scale)))', () => {
    const placement: PackPlacement = {
      ...SPEC_EXAMPLE_PLACEMENT,
      sourceWidth: 32,
      sourceHeight: 31,
      width: 32,
      height: 31,
    };
    const meta: AtlasJsonMeta = { ...SPEC_EXAMPLE_META, scale: 2 };
    const frame = buildJsonFrame(placement, { trim: SPEC_EXAMPLE_TRIM }, meta);
    // 64*2=128, 64*2=128 for the source; frame keeps packer-provided dims.
    expect(frame.sourceSize).toEqual({ w: 128, h: 128 });
    expect(frame.frame).toEqual({ x: 2, y: 2, w: 32, h: 31 });
  });

  it('keepOriginalSize reports trimmed:false with zero offset', () => {
    const frame = buildJsonFrame(SPEC_EXAMPLE_PLACEMENT, {
      trim: SPEC_EXAMPLE_TRIM,
      keepOriginalSize: true,
    }, SPEC_EXAMPLE_META);
    expect(frame.trimmed).toBe(false);
    expect(frame.spriteSourceSize).toEqual({ x: 0, y: 0, w: 64, h: 62 });
    expect(frame.sourceSize).toEqual({ w: 64, h: 64 });
  });

  it('array filename defaults to <name>.png when no fileName given', () => {
    const entries = buildJsonArray([SPEC_EXAMPLE_PLACEMENT], [undefined], SPEC_EXAMPLE_META);
    expect(entries[0].filename).toBe('hero_idle_0.png');
  });

  it('serialization is deterministic and 2-space indented', () => {
    const a = serializeAtlasJson(specExampleHash());
    const b = serializeAtlasJson(specExampleHash());
    expect(a).toBe(b);
    expect(a.split('\n')[1]).toBe('  "frames": {');
  });
});

/* ------------------------------------------------------------------ */
/* ZIP bundle (SPEC §6.4)                                              */
/* ------------------------------------------------------------------ */

const README_INFO: ReadmeInfo = {
  bins: 2,
  sprites: 6,
  mode: 'maxrects',
  padding: 2,
  extrude: 2,
  scale: 1,
  allowRotation: true,
  imageFormat: 'png',
};

describe('ZIP bundle (SPEC §6.4)', () => {
  it('bundles atlas images + JSON + README.md, verified via JSZip in-process', async () => {
    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]); // PNG signature
    const blob = await buildExportZip([
      { name: 'atlas-1.json', data: '{"frames":{}}' },
      { name: 'atlas-2.json', data: '{"frames":{}}' },
      { name: 'atlas-1.png', data: pngBytes },
      { name: 'atlas-2.png', data: pngBytes },
      { name: 'README.md', data: generateReadme(README_INFO) },
    ]);
    expect(blob).toBeInstanceOf(Blob);

    const zip = await JSZip.loadAsync(blob);
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual([
      'README.md',
      'atlas-1.json',
      'atlas-1.png',
      'atlas-2.json',
      'atlas-2.png',
    ]);

    expect(await zip.file('atlas-1.json')?.async('string')).toBe('{"frames":{}}');
    const png = await zip.file('atlas-1.png')?.async('uint8array');
    expect(Array.from(png ?? [])).toEqual(Array.from(pngBytes));
    const readme = await zip.file('README.md')?.async('string');
    expect(readme).toContain('# sprite-maker atlas export');
    expect(readme).toContain('maxrects');

    // Entries are stored in deterministic (name-sorted) order.
    const entryOrder = Object.keys(zip.files);
    expect(entryOrder).toEqual([...entryOrder].sort());
  });

  it('rejects duplicate entry names', async () => {
    await expect(
      buildExportZip([
        { name: 'atlas-1.png', data: 'a' },
        { name: 'atlas-1.png', data: 'b' },
      ]),
    ).rejects.toThrow(/duplicate ZIP entry/);
  });

  it('README lists pack settings and is deterministic', () => {
    const a = generateReadme(README_INFO);
    const b = generateReadme({ ...README_INFO });
    expect(a).toBe(b);
    expect(a).toContain('| Scale | 1× |');
    expect(a).toContain('| Extrude (bleed) | 2 px |');
    expect(a).toContain('rotated frames swap w/h');
  });

  it('README falls back to generic wiring notes without an engine preset', () => {
    const readme = generateReadme(README_INFO);
    expect(readme).toContain('## Wiring notes');
    expect(readme).not.toContain('## Engine wiring');
  });

  it('README leads with the selected engine preset snippet (WP6, SPEC §2-J3)', () => {
    const phaser = generateReadme({
      ...README_INFO,
      engine: { label: 'Phaser 3', body: getEnginePreset('phaser3').readmeBody },
    });
    expect(phaser).toContain('## Engine wiring — Phaser 3');
    expect(phaser).toContain('this.load.atlas(');
    expect(phaser).not.toContain('## Wiring notes');

    const tp = generateReadme({
      ...README_INFO,
      engine: { label: 'TexturePacker JSON Array', body: getEnginePreset('texturepacker-array').readmeBody },
    });
    expect(tp).toContain('## Engine wiring — TexturePacker JSON Array');
    expect(tp).toContain('JSON Array');
  });
});

/* ------------------------------------------------------------------ */
/* buildAtlasZip — ZIP contents options (WP6, SPEC §6.4)               */
/* ------------------------------------------------------------------ */

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Minimal pack output for service-level ZIP tests. */
function fakeAtlasOutput(): PackAtlasOutput {
  return {
    pack: {
      mode: 'maxrects',
      bins: [
        {
          index: 0,
          width: 64,
          height: 64,
          placements: [
            { name: 'hero', x: 0, y: 0, width: 32, height: 32, rotated: false, sourceWidth: 32, sourceHeight: 32 },
          ],
        },
      ],
      unplaced: [],
      warnings: [],
      padding: 2,
      extrude: 0,
      scale: 1,
      nearestNeighbour: false,
      allowRotation: false,
    },
    sprites: [],
    atlases: [
      {
        number: 1,
        width: 64,
        height: 64,
        imageName: 'atlas-1.png',
        image: new Blob([PNG_BYTES], { type: 'image/png' }),
        hashJsonName: 'atlas-1.json',
        hashJson: '{"frames":{}}',
        arrayJsonName: 'atlas-1-array.json',
        arrayJson: '[]',
      },
    ],
    strategy: 'worker',
  } as unknown as PackAtlasOutput;
}

describe('buildAtlasZip (WP6 export service)', () => {
  it('bundles images + both JSON schemas + engine README by default', async () => {
    const { blob, fileCount } = await buildAtlasZip(fakeAtlasOutput(), {
      enginePresetId: 'phaser3',
    });
    const zip = await JSZip.loadAsync(blob);
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual([
      'README.md',
      'atlas-1-array.json',
      'atlas-1.json',
      'atlas-1.png',
    ]);
    expect(fileCount).toBe(4);
    const readme = await zip.file('README.md')?.async('string');
    expect(readme).toContain('## Engine wiring — Phaser 3');
    expect(readme).toContain('this.load.atlas(');
  });

  it('omits README.md when the ZIP contents option is off', async () => {
    const { blob, fileCount } = await buildAtlasZip(fakeAtlasOutput(), {
      includeReadme: false,
    });
    const zip = await JSZip.loadAsync(blob);
    expect(Object.keys(zip.files)).not.toContain('README.md');
    expect(fileCount).toBe(3);
  });

  it('omits atlas images when the ZIP contents option is off (JSON stays)', async () => {
    const { blob } = await buildAtlasZip(fakeAtlasOutput(), { zipIncludeImages: false });
    const zip = await JSZip.loadAsync(blob);
    const names = Object.keys(zip.files).sort();
    expect(names).toEqual(['README.md', 'atlas-1-array.json', 'atlas-1.json']);
  });

  it('the texturepacker-array preset drives the array-schema README', async () => {
    const { blob } = await buildAtlasZip(fakeAtlasOutput(), {
      enginePresetId: 'texturepacker-array',
    });
    const zip = await JSZip.loadAsync(blob);
    const readme = await zip.file('README.md')?.async('string');
    expect(readme).toContain('## Engine wiring — TexturePacker JSON Array');
    expect(readme).toContain('JSON Array');
  });
});

/* ------------------------------------------------------------------ */
/* Project JSON save/load (SPEC §6.4)                                  */
/* ------------------------------------------------------------------ */

const SAMPLE_SETTINGS: ProjectSettings = {
  layoutMode: 'maxrects',
  maxWidth: 2048,
  maxHeight: 2048,
  padding: 2,
  extrude: 2,
  allowRotation: true,
  scale: 1,
  nearestNeighbour: true,
  multiBin: false,
  keepOriginalSize: false,
  jsonFormats: ['hash', 'array'],
  imageFormat: 'png',
  webpQuality: 0.9,
};

const SAMPLE_DOC: ProjectDocument = createProjectDocument(SAMPLE_SETTINGS, [
  { name: 'enemies/slime_0', fileName: 'slime.png', width: 64, height: 64 },
  { name: 'hero_idle_0', fileName: 'hero.png', width: 48, height: 62 },
]);

describe('project JSON (SPEC §6.4)', () => {
  it('round-trips settings + file list (names/dims only)', () => {
    const text = stringifyProject(SAMPLE_DOC);
    const loaded = parseProjectJson(text);
    expect(loaded).toEqual(SAMPLE_DOC);
    expect(loaded.format).toBe(PROJECT_FORMAT);
    expect(loaded.version).toBe(PROJECT_VERSION);
    expect(loaded.files.length).toBe(2);
    expect(loaded.files[0]).toEqual({
      name: 'enemies/slime_0',
      fileName: 'slime.png',
      width: 64,
      height: 64,
    });
  });

  it('serialization is deterministic', () => {
    expect(stringifyProject(SAMPLE_DOC)).toBe(stringifyProject(SAMPLE_DOC));
  });

  it('carries no pixel data in the document', () => {
    const text = stringifyProject(SAMPLE_DOC);
    expect(text).not.toMatch(/pixel|rgba|bitmap|base64/i);
  });

  it('rejects pixel-like fields anywhere in the tree', () => {
    const base = JSON.parse(stringifyProject(SAMPLE_DOC)) as Record<string, unknown>;

    const withPixels = JSON.parse(stringifyProject(SAMPLE_DOC)) as {
      files: Array<Record<string, unknown>>;
    };
    withPixels.files[0]['pixels'] = [1, 2, 3];
    expect(() => parseProjectJson(JSON.stringify(withPixels))).toThrow(ProjectJsonError);

    const withRgba = { ...base, settings: { ...(base['settings'] as object), rgba: 'x' } };
    expect(() => parseProjectJson(JSON.stringify(withRgba))).toThrow(/pixel data/i);

    const nested = { ...base, extras: { deep: { imagedata: { data: [] } } } };
    expect(() => parseProjectJson(JSON.stringify(nested))).toThrow(ProjectJsonError);
  });

  it('rejects malformed structure with a path', () => {
    expect(() => parseProjectJson('not json')).toThrow(/Invalid project JSON/);

    const missingFormat = JSON.parse(stringifyProject(SAMPLE_DOC)) as Record<string, unknown>;
    delete missingFormat['format'];
    expect(() => parseProjectJson(JSON.stringify(missingFormat))).toThrow(ProjectJsonError);

    const wrongVersion = { ...JSON.parse(stringifyProject(SAMPLE_DOC)), version: 99 };
    expect(() => parseProjectJson(JSON.stringify(wrongVersion))).toThrow(/unsupported version/);

    const badMode = {
      ...JSON.parse(stringifyProject(SAMPLE_DOC)),
      settings: { ...SAMPLE_SETTINGS, layoutMode: 'diagonal' },
    };
    expect(() => parseProjectJson(JSON.stringify(badMode))).toThrow(/layout mode/);

    const badFormat = {
      ...JSON.parse(stringifyProject(SAMPLE_DOC)),
      settings: { ...SAMPLE_SETTINGS, jsonFormats: ['csv'] },
    };
    expect(() => parseProjectJson(JSON.stringify(badFormat))).toThrow(ProjectJsonError);
  });

  it('ProjectJsonError exposes the failing path', () => {
    const doc = JSON.parse(stringifyProject(SAMPLE_DOC)) as { files: Array<Record<string, unknown>> };
    doc.files[1]['width'] = 'wide';
    try {
      parseProjectJson(JSON.stringify(doc));
      expect.unreachable('should have thrown');
    } catch (err) {
      expect(err).toBeInstanceOf(ProjectJsonError);
      expect((err as ProjectJsonError).path).toBe('(root).files[1].width');
    }
  });
});
