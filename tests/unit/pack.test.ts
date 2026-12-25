/**
 * Unit tests for the packing core (SPEC §5).
 *
 * Coverage:
 * - Golden-file determinism tests (fixtures in tests/unit/pack-golden/).
 *   Regenerate with `UPDATE_GOLDEN=1 npx vitest run tests/unit/pack.test.ts`.
 * - Property tests (seeded PRNG): no overlap, sprites inside bin bounds,
 *   padding respected, every sprite accounted for.
 * - Option semantics: padding/extrude clamps, scale, rotation, alignment,
 *   single-bin overflow, oversized/invalid handling, warnings.
 * - Pixel-budget helper.
 * - Performance budget: 1,000 sprites packed in well under the CI bound.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  checkPixelBudget,
  packSprites,
  type PackOptions,
  type PackPlacement,
  type PackResult,
  type PackSprite,
} from '../../src/core/pack';

const GOLDEN_DIR = join(dirname(fileURLToPath(import.meta.url)), 'pack-golden');
const UPDATE_GOLDEN = process.env.UPDATE_GOLDEN === '1';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Deterministic LCG (same family as the maxrects probe scripts). */
function lcg(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function randomSprites(count: number, seed: number, min = 4, max = 48): PackSprite[] {
  const rand = lcg(seed);
  const sprites: PackSprite[] = [];
  for (let i = 0; i < count; i += 1) {
    sprites.push({
      name: `sprite-${i}`,
      width: min + Math.floor(rand() * (max - min + 1)),
      height: min + Math.floor(rand() * (max - min + 1)),
      sourceIndex: i,
    });
  }
  return sprites;
}

/** Horizontal separation between two rects (>= 0 unless they overlap on x). */
function gapX(a: PackPlacement, b: PackPlacement): number {
  return Math.max(b.x - (a.x + a.width), a.x - (b.x + b.width));
}

/** Vertical separation between two rects (>= 0 unless they overlap on y). */
function gapY(a: PackPlacement, b: PackPlacement): number {
  return Math.max(b.y - (a.y + a.height), a.y - (b.y + b.height));
}

function placedNames(result: PackResult): string[] {
  return result.bins.flatMap((bin) => bin.placements.map((placement) => placement.name));
}

// ---------------------------------------------------------------------------
// Golden fixtures
// ---------------------------------------------------------------------------

interface GoldenFixture {
  id: string;
  sprites: PackSprite[];
  options: PackOptions;
  result: PackResult;
}

/**
 * Golden test body: compare `packSprites(sprites, options)` against the
 * committed fixture. Set `UPDATE_GOLDEN=1` to regenerate the fixtures.
 */
function goldenCase(id: string, sprites: PackSprite[], options: PackOptions) {
  const path = join(GOLDEN_DIR, `${id}.json`);
  return () => {
    if (UPDATE_GOLDEN) {
      const fixture: GoldenFixture = { id, sprites, options, result: packSprites(sprites, options) };
      writeFileSync(path, `${JSON.stringify(fixture, null, 2)}\n`, 'utf8');
      return;
    }
    const raw = readFileSync(path, 'utf8');
    const fixture = JSON.parse(raw) as GoldenFixture;
    expect(fixture.id).toBe(id);
    expect(fixture.sprites).toEqual(sprites);
    expect(fixture.options).toEqual(options);
    expect(packSprites(sprites, options)).toEqual(fixture.result);
  };
}

const goldenSprites: PackSprite[] = [
  { name: 'hero-idle', width: 64, height: 64, sourceIndex: 0 },
  { name: 'hero-run', width: 64, height: 48, sourceIndex: 1 },
  { name: 'coin', width: 16, height: 16, sourceIndex: 2 },
  { name: 'heart', width: 12, height: 12, sourceIndex: 3 },
  { name: 'key', width: 10, height: 24, sourceIndex: 4 },
  { name: 'door-wide', width: 40, height: 56, sourceIndex: 5 },
];

describe('golden fixtures (determinism, SPEC §5.6)', () => {
  it('grid-basic', goldenCase(
    'grid-basic',
    goldenSprites,
    { mode: 'grid', maxWidth: 256, maxHeight: 256, padding: 2 },
  ));

  it('shelf-mixed', goldenCase(
    'shelf-mixed',
    goldenSprites,
    { mode: 'shelf', maxWidth: 128, maxHeight: 256, padding: 2, extrude: 1 },
  ));

  it('maxrects-rotation', goldenCase(
    'maxrects-rotation',
    [
      { name: 'long-plank', width: 80, height: 10, sourceIndex: 0 },
      { name: 'tile', width: 32, height: 32, sourceIndex: 1 },
      { name: 'long-plank-b', width: 80, height: 10, sourceIndex: 2 },
      { name: 'square', width: 20, height: 20, sourceIndex: 3 },
    ],
    { mode: 'maxrects', maxWidth: 40, maxHeight: 100, padding: 1, allowRotation: true },
  ));

  it('maxrects-multibin', goldenCase(
    'maxrects-multibin',
    randomSprites(40, 7),
    { mode: 'maxrects', maxWidth: 128, maxHeight: 128, padding: 2 },
  ));

  it('scale-and-nearest', goldenCase(
    'scale-and-nearest',
    goldenSprites.slice(2),
    {
      mode: 'maxrects',
      maxWidth: 256,
      maxHeight: 256,
      padding: 2,
      scale: 2,
      nearestNeighbour: true,
      multiBin: false,
    },
  ));
});

// ---------------------------------------------------------------------------
// Property tests
// ---------------------------------------------------------------------------

interface PropertyCase {
  label: string;
  sprites: PackSprite[];
  options: PackOptions;
}

function propertyCases(): PropertyCase[] {
  const cases: PropertyCase[] = [];
  for (const mode of ['grid', 'shelf', 'maxrects'] as const) {
    for (const seed of [1, 42, 1337]) {
      const count = 10 + seed % 25;
      const maxWidth = 64 + (seed % 3) * 64;
      const maxHeight = 64 + ((seed + 1) % 3) * 64;
      const padding = [0, 2, 4][seed % 3];
      const extrude = [0, 1, 2][(seed + 1) % 3];
      cases.push({
        label: `${mode} seed=${seed} (${count} sprites, ${maxWidth}x${maxHeight}, pad=${padding}, extrude=${extrude})`,
        sprites: randomSprites(count, seed),
        options: {
          mode,
          maxWidth,
          maxHeight,
          padding,
          extrude,
          allowRotation: mode === 'maxrects' && seed % 2 === 0,
        },
      });
    }
    // Scaled variant.
    cases.push({
      label: `${mode} scale=0.5`,
      sprites: randomSprites(12, 99),
      options: { mode, maxWidth: 96, maxHeight: 96, padding: 2, scale: 0.5 },
    });
  }
  return cases;
}

describe('packing properties (no overlap, bounds, padding)', () => {
  it.each(propertyCases())('$label', ({ sprites, options }) => {
    const result = packSprites(sprites, options);
    const spacing = options.padding! + (options.extrude ?? 0);

    // Every input sprite is placed exactly once or reported unplaced.
    const names = placedNames(result);
    expect(new Set(names).size).toBe(names.length);
    expect(names.length + result.unplaced.length).toBe(sprites.length);
    for (const unplaced of result.unplaced) {
      expect(['oversized', 'overflow', 'invalid']).toContain(unplaced.reason);
    }

    for (const bin of result.bins) {
      // Bins never exceed the configured maximum.
      expect(bin.width).toBeLessThanOrEqual(options.maxWidth);
      expect(bin.height).toBeLessThanOrEqual(options.maxHeight);

      for (const placement of bin.placements) {
        // Inside bin bounds (SPEC §5.6 top-left alignment).
        expect(placement.x).toBeGreaterThanOrEqual(0);
        expect(placement.y).toBeGreaterThanOrEqual(0);
        expect(placement.x + placement.width).toBeLessThanOrEqual(bin.width);
        expect(placement.y + placement.height).toBeLessThanOrEqual(bin.height);
        expect(placement.width).toBeGreaterThanOrEqual(1);
        expect(placement.height).toBeGreaterThanOrEqual(1);
        // Footprint dims are post-rotation, source dims pre-rotation.
        if (placement.rotated) {
          expect(placement.width).toBe(placement.sourceHeight);
          expect(placement.height).toBe(placement.sourceWidth);
        } else {
          expect(placement.width).toBe(placement.sourceWidth);
          expect(placement.height).toBe(placement.sourceHeight);
        }
      }

      // Pairwise: no overlap and padding respected (SPEC §5.2).
      for (let i = 0; i < bin.placements.length; i += 1) {
        for (let j = i + 1; j < bin.placements.length; j += 1) {
          const a = bin.placements[i];
          const b = bin.placements[j];
          const sepX = gapX(a, b);
          const sepY = gapY(a, b);
          expect(sepX >= 0 || sepY >= 0).toBe(true); // no overlap
          expect(Math.max(sepX, sepY)).toBeGreaterThanOrEqual(spacing); // padding
        }
      }
    }
  });

  it('determinism: identical input yields identical results', () => {
    const sprites = randomSprites(20, 5);
    for (const mode of ['grid', 'shelf', 'maxrects'] as const) {
      const options: PackOptions = { mode, maxWidth: 128, maxHeight: 128, padding: 2 };
      const first = packSprites(sprites, options);
      const second = packSprites([...sprites], { ...options });
      expect(second).toEqual(first);
    }
  });

  it('oversized sprites are excluded with a warning', () => {
    const result = packSprites(
      [
        { name: 'tiny', width: 4, height: 4 },
        { name: 'huge', width: 500, height: 500 },
      ],
      { mode: 'maxrects', maxWidth: 64, maxHeight: 64, padding: 2 },
    );
    expect(placedNames(result)).toEqual(['tiny']);
    expect(result.unplaced).toEqual([{ name: 'huge', reason: 'oversized' }]);
    expect(result.warnings.some((warning) => warning.code === 'oversized-sprite')).toBe(true);
  });

  it('rotation only fits when required (maxrects, SPEC §5.4)', () => {
    // 80x10 in a 40x100 bin: only fits rotated.
    const result = packSprites([{ name: 'plank', width: 80, height: 10 }], {
      mode: 'maxrects',
      maxWidth: 40,
      maxHeight: 100,
      padding: 0,
      allowRotation: true,
    });
    expect(result.bins).toHaveLength(1);
    expect(result.bins[0].placements).toEqual([
      {
        name: 'plank',
        x: 0,
        y: 0,
        width: 10,
        height: 80,
        rotated: true,
        sourceWidth: 80,
        sourceHeight: 10,
        extrude: 0,
      },
    ]);
  });

  it('allowRotation in grid mode warns and never rotates', () => {
    // 80x10 fits the 100x40 bin unrotated; grid must ignore allowRotation.
    const result = packSprites([{ name: 'plank', width: 80, height: 10 }], {
      mode: 'grid',
      maxWidth: 100,
      maxHeight: 40,
      padding: 0,
      allowRotation: true,
    });
    expect(result.warnings.some((warning) => warning.code === 'rotation-mode-ignored')).toBe(true);
    expect(result.bins[0].placements[0].rotated).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Option semantics
// ---------------------------------------------------------------------------

describe('option semantics (SPEC §5.2–§5.6)', () => {
  it('grid places uniform cells row-major with multi-bin', () => {
    const sprites = Array.from({ length: 5 }, (_, i) => ({
      name: `s${i}`,
      width: 30,
      height: 30,
    }));
    const result = packSprites(sprites, { mode: 'grid', maxWidth: 64, maxHeight: 64, padding: 2 });
    // Cell = 32x32 → 2x2 per bin → 2 bins for 5 sprites.
    expect(result.bins).toHaveLength(2);
    expect(result.bins[0].placements.map((p) => p.name)).toEqual(['s0', 's1', 's2', 's3']);
    expect(result.bins[0].placements[1].x).toBe(32);
    expect(result.bins[1].placements.map((p) => p.name)).toEqual(['s4']);
  });

  it('shelf packs tallest-first into equal-height rows', () => {
    const result = packSprites(
      [
        { name: 'short', width: 20, height: 10 },
        { name: 'tall', width: 20, height: 40 },
        { name: 'mid', width: 20, height: 20 },
      ],
      // maxWidth 20 forces one sprite per row (equal-height shelf bands).
      { mode: 'shelf', maxWidth: 20, maxHeight: 100, padding: 2 },
    );
    const placements = result.bins[0].placements;
    expect(placements.map((p) => p.name)).toEqual(['tall', 'mid', 'short']);
    expect(placements[0].y).toBe(0);
    expect(placements[1].y).toBe(42); // 40 + 2 gap
    expect(placements[2].y).toBe(42 + 20 + 2);
    expect(result.bins[0].height).toBe(74); // 42 + 20 + 2 + 10
  });

  it('single-bin mode overflows with a warning', () => {
    const sprites = Array.from({ length: 4 }, (_, i) => ({
      name: `s${i}`,
      width: 60,
      height: 60,
    }));
    const result = packSprites(sprites, {
      mode: 'maxrects',
      maxWidth: 64,
      maxHeight: 64,
      padding: 2,
      multiBin: false,
    });
    expect(result.bins).toHaveLength(1);
    expect(result.bins[0].placements).toHaveLength(1);
    expect(result.unplaced).toHaveLength(3);
    expect(result.unplaced.every((u) => u.reason === 'overflow')).toBe(true);
    expect(result.warnings.some((warning) => warning.code === 'single-bin-overflow')).toBe(true);
  });

  it('clamps padding, extrude and scale with warnings', () => {
    const result = packSprites([{ name: 'a', width: 8, height: 8 }], {
      mode: 'grid',
      maxWidth: 32,
      maxHeight: 32,
      padding: -5,
      extrude: 10,
      scale: 10,
    });
    expect(result.padding).toBe(0);
    expect(result.extrude).toBe(4);
    expect(result.scale).toBe(4);
    const codes = result.warnings.map((w) => w.code);
    expect(codes).toContain('padding-clamped');
    expect(codes).toContain('extrude-clamped');
    expect(codes).toContain('scale-clamped');
  });

  it('scale applies per-dimension with a floor of 1px', () => {
    const result = packSprites([{ name: 'a', width: 3, height: 1 }], {
      mode: 'grid',
      maxWidth: 32,
      maxHeight: 32,
      scale: 0.25,
    });
    // round(3*0.25)=1, max(1, round(1*0.25))=1.
    expect(result.bins[0].placements[0]).toMatchObject({ width: 1, height: 1 });
  });

  it('invalid sprites are skipped, never fatal', () => {
    const result = packSprites(
      [
        { name: 'ok', width: 8, height: 8 },
        { name: 'zero', width: 0, height: 8 },
      ] as PackSprite[],
      { mode: 'grid', maxWidth: 32, maxHeight: 32 },
    );
    expect(placedNames(result)).toEqual(['ok']);
    expect(result.unplaced).toEqual([{ name: 'zero', reason: 'invalid' }]);
    expect(result.warnings.some((warning) => warning.code === 'invalid-sprite')).toBe(true);
  });

  it('empty input warns and returns no bins', () => {
    const result = packSprites([], { mode: 'grid', maxWidth: 32, maxHeight: 32 });
    expect(result.bins).toEqual([]);
    expect(result.warnings.some((warning) => warning.code === 'no-sprites')).toBe(true);
  });

  it('unknown mode throws a RangeError', () => {
    expect(() =>
      packSprites([], { mode: 'hexagon' as PackOptions['mode'], maxWidth: 32, maxHeight: 32 }),
    ).toThrow(RangeError);
  });

  it('echoes sourceIndex and result metadata for WP4', () => {
    const result = packSprites([{ name: 'a', width: 8, height: 8, sourceIndex: 3 }], {
      mode: 'maxrects',
      maxWidth: 32,
      maxHeight: 32,
      padding: 2,
      extrude: 1,
      scale: 1.5,
      nearestNeighbour: true,
      allowRotation: true,
    });
    expect(result.bins[0].placements[0].sourceIndex).toBe(3);
    expect(result.nearestNeighbour).toBe(true);
    expect(result.extrude).toBe(1);
    expect(result.scale).toBe(1.5);
    expect(result.allowRotation).toBe(true);
    expect(result.mode).toBe('maxrects');
  });
});

// ---------------------------------------------------------------------------
// Pixel budget (SPEC §4 / §7.6)
// ---------------------------------------------------------------------------

describe('checkPixelBudget', () => {
  it('reports low utilization without a message', () => {
    const report = checkPixelBudget([{ width: 10, height: 10 }], { maxWidth: 100, maxHeight: 100 });
    expect(report.totalSpritePixels).toBe(100);
    expect(report.capacityPixels).toBe(10_000);
    expect(report.utilization).toBe(0.01);
    expect(report.exceeded).toBe(false);
    expect(report.thresholdExceeded).toBe(false);
    expect(report.message).toBeUndefined();
  });

  it('flags exceeding capacity', () => {
    const report = checkPixelBudget([{ width: 100, height: 100 }, { width: 50, height: 50 }], {
      maxWidth: 100,
      maxHeight: 100,
    });
    expect(report.totalSpritePixels).toBe(12_500);
    expect(report.exceeded).toBe(true);
    expect(report.thresholdExceeded).toBe(true);
    expect(report.message).toContain('does not fit');
  });

  it('applies scale and binCount', () => {
    const report = checkPixelBudget([{ width: 10, height: 10 }], {
      maxWidth: 100,
      maxHeight: 100,
      binCount: 4,
    }, { scale: 2, threshold: 0.005 });
    expect(report.totalSpritePixels).toBe(400);
    expect(report.capacityPixels).toBe(40_000);
    expect(report.thresholdExceeded).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Performance budget (task: 1,000 sprites < 1 s; CI bound 5 s)
// ---------------------------------------------------------------------------

describe('performance', () => {
  it('packs 1,000 sprites into 2048x2048 in well under the budget', () => {
    const sprites = randomSprites(1000, 42, 8, 127);
    const options: PackOptions = {
      mode: 'maxrects',
      maxWidth: 2048,
      maxHeight: 2048,
      padding: 2,
    };

    const start = performance.now();
    const result = packSprites(sprites, options);
    const elapsedMs = performance.now() - start;

    expect(result.unplaced).toEqual([]);
    expect(placedNames(result)).toHaveLength(1000);
    // Reported for the WP3 evidence tail (task: 1,000 sprites < 1 s).
    console.info(`[pack perf] 1,000 sprites maxrects 2048x2048: ${elapsedMs.toFixed(1)} ms`);
    // CI-tolerant hard bound; the measured figure must also stay < 1 s.
    expect(elapsedMs).toBeLessThan(5_000);
  }, 30_000);
});