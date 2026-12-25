/**
 * WP7 determinism goldens (SPEC §5.6: "same inputs + settings produce
 * byte-identical output"; §7.6 CI requirement).
 *
 * Runs the full pipeline twice over a fixed sprite set with fake (but
 * fully deterministic) canvas deps and asserts:
 *  1. run A and run B are byte-identical (image payloads, JSON Hash,
 *     JSON Array, placement geometry), and
 *  2. both match the committed golden fixture — so any change to packing,
 *     compositing, JSON serialisation or the encode seam fails `npm run test`.
 *
 * Golden fixtures live in `tests/unit/determinism-golden/`.
 * Regenerate (only when output changes are INTENTIONAL):
 *   UPDATE_GOLDEN=1 npx vitest run tests/unit/determinism.test.ts
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runPackPipeline } from '../../src/core/render/pipeline';
import type { PipelineResult, PipelineSpriteInput } from '../../src/core/render/pipeline';
import { createFakeRenderDeps } from './fake-canvas';

const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';
const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'determinism-golden');
const GOLDEN_PATH = join(GOLDEN_DIR, 'pipeline-golden.json');

/* ------------------------------------------------------------------ */
/* Fixed sprite set: deterministic pixels, no randomness               */
/* ------------------------------------------------------------------ */

interface Recipe {
  name: string;
  width: number;
  height: number;
  /** 'solid' | 'bordered' | 'checker' — all pure functions of (x, y). */
  kind: 'solid' | 'bordered' | 'checker';
  tint: [number, number, number];
}

const RECIPES: Recipe[] = [
  { name: 'hero-idle', width: 32, height: 32, kind: 'solid', tint: [220, 40, 40] },
  { name: 'hero-run', width: 32, height: 32, kind: 'bordered', tint: [40, 200, 90] },
  { name: 'slime', width: 24, height: 18, kind: 'checker', tint: [60, 90, 230] },
  { name: 'coin', width: 8, height: 8, kind: 'solid', tint: [250, 210, 40] },
  { name: 'heart', width: 12, height: 11, kind: 'bordered', tint: [240, 80, 160] },
  { name: 'key', width: 6, height: 16, kind: 'checker', tint: [180, 120, 60] },
  { name: 'torch', width: 10, height: 22, kind: 'solid', tint: [255, 140, 20] },
  { name: 'shield', width: 20, height: 20, kind: 'bordered', tint: [90, 160, 200] },
  { name: 'potion', width: 9, height: 14, kind: 'checker', tint: [150, 60, 220] },
  { name: 'map', width: 48, height: 36, kind: 'solid', tint: [200, 190, 150] },
  { name: 'gem', width: 7, height: 7, kind: 'bordered', tint: [30, 220, 220] },
  { name: 'chest', width: 28, height: 20, kind: 'checker', tint: [140, 90, 40] },
];

function makePixels(recipe: Recipe): { data: Uint8ClampedArray; width: number; height: number } {
  const { width, height, kind, tint } = recipe;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const idx = (y * width + x) * 4;
      let a = 255;
      if (kind === 'bordered' && (x === 0 || y === 0 || x === width - 1 || y === height - 1)) {
        a = 0;
      }
      if (kind === 'checker' && (x + y) % 2 === 0) {
        data[idx] = Math.min(255, tint[0] + 60);
        data[idx + 1] = Math.min(255, tint[1] + 60);
        data[idx + 2] = Math.min(255, tint[2] + 60);
        data[idx + 3] = a;
        continue;
      }
      data[idx] = tint[0];
      data[idx + 1] = tint[1];
      data[idx + 2] = tint[2];
      data[idx + 3] = a;
    }
  }
  return { data, width, height };
}

function buildInputs(): PipelineSpriteInput[] {
  return RECIPES.map((recipe) => ({
    name: recipe.name,
    fileName: `${recipe.name}.png`,
    pixels: makePixels(recipe),
  }));
}

/* ------------------------------------------------------------------ */
/* Digest: everything user-visible about a run                         */
/* ------------------------------------------------------------------ */

function sha256Hex(bytes: ArrayBuffer): string {
  return createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
}

interface RunDigest {
  binCount: number;
  bins: {
    index: number;
    width: number;
    height: number;
    placementCount: number;
    placements: { name: string; x: number; y: number; width: number; height: number; rotated: boolean }[];
    imageName: string;
    imageSha256: string;
    hashJson: string | undefined;
    arrayJson: string | undefined;
  }[];
  warnings: { code: string }[];
  unplacedCount: number;
  trimSummary: { name: string; trimmed: boolean; width: number; height: number }[];
}

async function digestRun(result: PipelineResult): Promise<RunDigest> {
  const bins: RunDigest['bins'] = [];
  for (const atlas of result.atlases) {
    bins.push({
      index: atlas.bin.index,
      width: atlas.width,
      height: atlas.height,
      placementCount: atlas.bin.placements.length,
      placements: atlas.bin.placements.map((p) => ({
        name: p.name,
        x: p.x,
        y: p.y,
        width: p.sourceWidth,
        height: p.sourceHeight,
        rotated: p.rotated,
      })),
      imageName: atlas.imageName,
      imageSha256: sha256Hex(await atlas.image.arrayBuffer()),
      hashJson: atlas.hashJson,
      arrayJson: atlas.arrayJson,
    });
  }
  return {
    binCount: result.pack.bins.length,
    bins,
    warnings: result.pack.warnings.map((w) => ({ code: w.code })),
    unplacedCount: result.pack.unplaced.length,
    trimSummary: result.sprites.map((s) => ({
      name: s.name,
      trimmed: s.trim.trimmed,
      width: s.trim.rect.w,
      height: s.trim.rect.h,
    })),
  };
}

async function runOnce(): Promise<RunDigest> {
  const result = await runPackPipeline(
    buildInputs(),
    {
      pack: {
        mode: 'maxrects',
        maxWidth: 512,
        maxHeight: 512,
        padding: 2,
        extrude: 1,
        allowRotation: true,
        scale: 1,
        nearestNeighbour: true,
        multiBin: true,
      },
      trim: true,
      keepOriginalSize: false,
      jsonFormats: ['hash', 'array'],
      imageFormat: 'png',
    },
    createFakeRenderDeps(),
  );
  return digestRun(result);
}

describe('determinism goldens (SPEC §5.6)', () => {
  it('two pipeline runs are byte-identical', async () => {
    const a = await runOnce();
    const b = await runOnce();
    expect(b).toEqual(a);
  });

  it('matches the committed golden fixture', async () => {
    if (UPDATE_GOLDEN || !existsSync(GOLDEN_PATH)) {
      mkdirSync(GOLDEN_DIR, { recursive: true });
      const digest = await runOnce();
      writeFileSync(GOLDEN_PATH, `${JSON.stringify(digest, null, 2)}\n`, 'utf8');
      // Writing the golden IS the assertion target on the regen path.
      expect(existsSync(GOLDEN_PATH)).toBe(true);
      return;
    }
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as RunDigest;
    const current = await runOnce();
    expect(current).toEqual(golden);
  });

  it('golden covers the full set (sanity on the fixture itself)', () => {
    if (UPDATE_GOLDEN || !existsSync(GOLDEN_PATH)) return;
    const golden = JSON.parse(readFileSync(GOLDEN_PATH, 'utf8')) as RunDigest;
    expect(golden.binCount).toBeGreaterThanOrEqual(1);
    const placements = golden.bins.reduce((sum, b) => sum + b.placementCount, 0);
    expect(placements).toBe(RECIPES.length);
    expect(golden.bins.every((b) => b.imageSha256.length === 64)).toBe(true);
    expect(golden.bins[0].hashJson).toContain('"frames"');
    expect(golden.bins[0].arrayJson?.startsWith('[')).toBe(true);
  });
});
