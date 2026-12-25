/**
 * WP7 large-set test (SPEC §7.6 / §2-J6): the 600-sprite deterministic set
 * exercised end-to-end through the chunked main-thread pipeline.
 *
 * Verifies:
 *  - the committed fixture ZIP + manifest agree with `largeSet.ts`
 *    (generator/module stay in sync),
 *  - the set crosses the §4 pixel-budget threshold and the budget warning
 *    the UI surfaces (`computePixelBudgetNotice`) fires for it,
 *  - the pipeline processes it in chunks (a yield per sprite + per bin),
 *  - determinism: two runs produce byte-identical atlas payloads + JSON,
 *  - timings are measured and recorded (artifact via
 *    `RECORD_LARGE_SET_TIMINGS=1 npx vitest run tests/unit/large-set.test.ts`,
 *    bounds asserted on every run so a perf regression fails CI).
 *
 * The fixture pixels come from `largeSet.ts` (same recipe as the generator);
 * the fake canvas keeps this browser-free. Real-browser import of the ZIP
 * is covered by `tests/e2e/large-set.spec.ts`.
 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { packOnMainThread } from '../../src/core/render/main-thread';
import { computeMemoryPressureWarning, computePixelBudgetNotice } from '../../src/app/state/memory';
import { DEFAULT_SETTINGS } from '../../src/app/state/defaults';
import type { PipelineSpriteInput } from '../../src/core/render/pipeline';
import type { PipelineResult } from '../../src/core/render/pipeline';
import type { SpriteEntry } from '../../src/app/state/types';
import { createFakeRenderDeps } from './fake-canvas';
import {
  LARGE_SET_CAPACITY,
  LARGE_SET_COUNT,
  buildLargeSetInputs,
  largeSetSpecs,
  largeSetTotalSourcePixels,
  largeSetUtilization,
} from '../fixtures/largeSet';

const HERE = dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = join(HERE, '../fixtures/large-manifest.json');
const ZIP_PATH = join(HERE, '../../public/fixtures/large-600.zip');
const TIMINGS_PATH = join(HERE, 'large-set-timings.json');

interface LargeManifest {
  seed: number;
  count: number;
  capacity: { maxWidth: number; maxHeight: number };
  totalSourcePixels: number;
  utilization: number;
  sprites: { name: string; width: number; height: number }[];
}

let manifest: LargeManifest;
let inputs: PipelineSpriteInput[];

beforeAll(() => {
  manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8')) as LargeManifest;
  inputs = buildLargeSetInputs();
});

function sha256(bytes: Uint8Array | ArrayBuffer): string {
  return createHash('sha256')
    .update(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes))
    .digest('hex');
}

/** One chunked pipeline run with a counting yield step; returns result + ms. */
async function runLargeSet(): Promise<{ result: PipelineResult; yields: number; ms: number }> {
  let yields = 0;
  const start = performance.now();
  const result = await packOnMainThread(inputs, {
    pack: {
      mode: 'maxrects',
      maxWidth: LARGE_SET_CAPACITY.maxWidth,
      maxHeight: LARGE_SET_CAPACITY.maxHeight,
      padding: DEFAULT_SETTINGS.padding,
      extrude: DEFAULT_SETTINGS.extrude,
      allowRotation: DEFAULT_SETTINGS.allowRotation,
      scale: DEFAULT_SETTINGS.scale,
      nearestNeighbour: DEFAULT_SETTINGS.nearestNeighbour,
      multiBin: DEFAULT_SETTINGS.multiBin,
    },
    trim: DEFAULT_SETTINGS.trim,
    keepOriginalSize: DEFAULT_SETTINGS.keepOriginalSize,
    jsonFormats: DEFAULT_SETTINGS.jsonFormats,
    imageFormat: DEFAULT_SETTINGS.imageFormat,
    webpQuality: DEFAULT_SETTINGS.webpQuality,
    deps: createFakeRenderDeps(),
    yieldStep: async () => {
      yields += 1;
    },
  });
  return { result, yields, ms: performance.now() - start };
}

/** SpriteEntry list mirroring the set (for the budget-notice assertions). */
function largeSetEntries(): SpriteEntry[] {
  return largeSetSpecs().map((spec) => ({
    id: spec.name,
    name: spec.name.replace(/\.png$/, ''),
    fileName: spec.name,
    relativePath: spec.name,
    sourceBytes: spec.width * spec.height * 4,
    status: 'ok' as const,
    included: true,
    width: spec.width,
    height: spec.height,
  }));
}

describe('large-set fixture integrity (WP7)', () => {
  it('generator manifest matches the TS spec module', () => {
    expect(manifest.count).toBe(LARGE_SET_COUNT);
    expect(manifest.sprites).toHaveLength(LARGE_SET_COUNT);
    expect(manifest.capacity).toEqual(LARGE_SET_CAPACITY);
    const specs = largeSetSpecs();
    for (let i = 0; i < specs.length; i += 1) {
      expect(specs[i].name).toBe(manifest.sprites[i].name);
      expect(specs[i].width).toBe(manifest.sprites[i].width);
      expect(specs[i].height).toBe(manifest.sprites[i].height);
    }
    expect(manifest.totalSourcePixels).toBe(largeSetTotalSourcePixels());
    expect(manifest.utilization).toBeCloseTo(largeSetUtilization(), 5);
  });

  it('committed ZIP holds exactly 600 PNG entries', () => {
    const zip = readFileSync(ZIP_PATH);
    // End-of-central-directory: signature 0x06054b50 within the last 22+65535
    // bytes; entry counts at +8 (this disk) and +10 (total).
    let eocd = -1;
    const min = Math.max(0, zip.length - 22 - 0xffff);
    for (let i = zip.length - 22; i >= min; i -= 1) {
      if (zip.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    expect(eocd, 'ZIP end-of-central-directory not found').toBeGreaterThan(-1);
    expect(zip.readUInt16LE(eocd + 10)).toBe(LARGE_SET_COUNT);
    expect(zip.length).toBeGreaterThan(50_000); // sanity: real payload
  });

  it('600 sprites land above the §4 pixel-budget threshold', () => {
    expect(LARGE_SET_COUNT).toBeGreaterThanOrEqual(500);
    expect(largeSetUtilization()).toBeGreaterThanOrEqual(0.9);
  });
});

describe('large-set budget warning surfacing (SPEC §4 → UI)', () => {
  const settings = {
    maxWidth: DEFAULT_SETTINGS.maxWidth,
    maxHeight: DEFAULT_SETTINGS.maxHeight,
    multiBin: DEFAULT_SETTINGS.multiBin,
    scale: DEFAULT_SETTINGS.scale,
  };

  it('the pixel-budget notice fires for the 600-sprite set', () => {
    const notice = computePixelBudgetNotice(largeSetEntries(), settings);
    expect(notice).not.toBeNull();
    expect(notice!.utilization).toBeGreaterThanOrEqual(0.9);
    expect(notice!.message).toMatch(/budget|capacity|atlas|pixels/i);
  });

  it('records the memory-pressure heuristic verdict (expected quiet: raw RGBA < 256 MB)', () => {
    // Known WP7 limitation note: 600 small/mixed sprites ≈ 15–30 MB of raw
    // RGBA — far below the 256 MB pressure ceiling, and multi-bin keeps each
    // single bin under the 0.9 utilisation heuristic. The *budget* notice
    // above is the warning this set triggers; this assertion documents that
    // the two warnings never double up (the banner prefers the stronger one).
    const pressure = computeMemoryPressureWarning(largeSetEntries(), DEFAULT_SETTINGS);
    const notice = computePixelBudgetNotice(largeSetEntries(), settings);
    if (pressure) {
      // If pressure ever fires for this set, the banner shows it INSTEAD of
      // the notice — both paths must produce a message.
      expect(pressure.message).toBeTruthy();
    } else {
      expect(notice).not.toBeNull();
    }
  });
});

describe('large-set chunked pipeline (SPEC §7.6)', () => {
  it('processes all 600 sprites in chunks with recorded timings', async () => {
    const { result, yields, ms } = await runLargeSet();

    // Every sprite placed; nothing dropped or left unplaced.
    const placed = result.pack.bins.reduce((sum, bin) => sum + bin.placements.length, 0);
    expect(placed).toBe(LARGE_SET_COUNT);
    expect(result.pack.unplaced).toHaveLength(0);
    expect(result.sprites).toHaveLength(LARGE_SET_COUNT);

    // Multi-bin: ~3.8M source px + padding cannot fit one 2048² bin.
    expect(result.pack.bins.length).toBeGreaterThanOrEqual(2);

    // Chunked: one yield per sprite (trim loop) + one per encoded atlas —
    // proves the main-thread path interleaves with the event loop.
    expect(yields).toBeGreaterThanOrEqual(LARGE_SET_COUNT + result.pack.bins.length - 1);

    // Timings: measured, bounded (CI headroom), and recorded when asked.
    expect(ms).toBeGreaterThan(0);
    expect(ms).toBeLessThan(120_000); // generous ceiling; regression guard
    console.info(
      `[wp7] large set: ${LARGE_SET_COUNT} sprites in ${ms.toFixed(0)} ms ` +
        `(${result.pack.bins.length} bins, ${yields} yields)`,
    );

    if (process.env.RECORD_LARGE_SET_TIMINGS === '1') {
      writeFileSync(
        TIMINGS_PATH,
        `${JSON.stringify(
          {
            recordedAt: new Date().toISOString(),
            sprites: LARGE_SET_COUNT,
            bins: result.pack.bins.length,
            yields,
            totalMs: Math.round(ms * 10) / 10,
            msPerSprite: Math.round((ms / LARGE_SET_COUNT) * 1000) / 1000,
            utilization: Math.round(largeSetUtilization() * 1e4) / 1e4,
          },
          null,
          2,
        )}\n`,
        'utf8',
      );
    }
  });

  it('two runs are byte-identical (determinism at scale)', async () => {
    const first = await runLargeSet();
    const second = await runLargeSet();

    expect(first.result.pack.bins.length).toBe(second.result.pack.bins.length);
    for (let i = 0; i < first.result.atlases.length; i += 1) {
      const a = first.result.atlases[i];
      const b = second.result.atlases[i];
      expect(a.imageName).toBe(b.imageName);
      expect(a.width).toBe(b.width);
      expect(a.height).toBe(b.height);
      expect(sha256(await a.image.arrayBuffer())).toBe(sha256(await b.image.arrayBuffer()));
      expect(a.hashJson).toBe(b.hashJson);
      expect(a.arrayJson).toBe(b.arrayJson);
    }
  });
});
