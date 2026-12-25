/**
 * Deterministic 600-sprite large set (WP7, SPEC §7.6 large-set path).
 *
 * Source of truth for the pixel/dimension recipe shared with the fixture
 * generator (`tests/fixtures/generate.mjs` — keep the PRNG and spec loop
 * in sync; the unit tests cross-verify the committed ZIP against this
 * module and the manifest). Seeded mulberry32 → same 600 sprites on every
 * run/platform: a deterministic basis for chunking, budget-warning and
 * timing assertions.
 *
 * Mixture: ~47% large squares (64–160 px), ~53% small squares (8–48 px),
 * tuned so total source pixels land just above the 90% budget threshold of
 * a 2048×2048 bin (~3.9 M px ≈ 92–93% utilisation) — large enough to trigger
 * the §4 budget warning, small enough to stay CI-friendly. Every third
 * sprite carries a 2 px transparent border so the trim path is exercised
 * at scale too.
 */

import type { PipelineSpriteInput } from '../../src/core/render/pipeline';
import type { RgbaImage } from '../../src/core/trim';

export const LARGE_SET_SEED = 20261225;
export const LARGE_SET_COUNT = 600;

/** Atlas capacity the set is budgeted against (matches DEFAULT_SETTINGS). */
export const LARGE_SET_CAPACITY = { maxWidth: 2048, maxHeight: 2048 } as const;

export interface LargeSetSpec {
  /** 0-based position in the set (drives the pixel pattern + border rule). */
  index: number;
  /** File name, e.g. `large-007.png`. */
  name: string;
  width: number;
  height: number;
}

/** mulberry32 — identical implementation to the generator script. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The deterministic spec list (dimensions only; pixels are lazy). */
export function largeSetSpecs(): LargeSetSpec[] {
  const rand = mulberry32(LARGE_SET_SEED);
  const specs: LargeSetSpec[] = [];
  for (let i = 0; i < LARGE_SET_COUNT; i += 1) {
    const large = rand() < 0.47;
    const side = large ? 64 + Math.floor(rand() * 97) : 8 + Math.floor(rand() * 41);
    specs.push({
      index: i,
      name: `large-${String(i).padStart(3, '0')}.png`,
      width: side,
      height: side,
    });
  }
  return specs;
}

/**
 * One pixel of sprite `index` at (x, y). Every third sprite gets a 2 px
 * fully transparent border (trimmable); the rest are opaque diagonal
 * stripes of two per-sprite colours (cheap to encode, compresses well).
 */
export function largeSetPixelAt(
  index: number,
  x: number,
  y: number,
  width: number,
  height: number,
): [number, number, number, number] {
  const bordered = index % 3 === 0;
  if (bordered && (x < 2 || y < 2 || x >= width - 2 || y >= height - 2)) {
    return [0, 0, 0, 0];
  }
  const c1 = [(index * 37) & 0xff, (index * 91) & 0xff, (index * 53) & 0xff];
  const c2 = [(index * 17 + 40) & 0xff, (index * 29 + 90) & 0xff, (index * 61 + 10) & 0xff];
  const stripe = ((x + y) >> 3) % 2 === 0 ? c1 : c2;
  return [stripe[0], stripe[1], stripe[2], 255];
}

/** Full RGBA buffer for one spec entry. */
export function largeSetPixels(spec: LargeSetSpec): RgbaImage {
  const { width, height, index } = spec;
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = largeSetPixelAt(index, x, y, width, height);
      const o = (y * width + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = a;
    }
  }
  return { data, width, height };
}

/** Pipeline inputs for the whole set (frame name without extension). */
export function buildLargeSetInputs(): PipelineSpriteInput[] {
  return largeSetSpecs().map((spec) => ({
    name: spec.name.replace(/\.png$/, ''),
    fileName: spec.name,
    pixels: largeSetPixels(spec),
  }));
}

/** Total source pixels of the set (budget-report semantics, scale 1). */
export function largeSetTotalSourcePixels(): number {
  return largeSetSpecs().reduce((sum, spec) => sum + spec.width * spec.height, 0);
}

/** totalSourcePixels / (2048 × 2048), for threshold assertions. */
export function largeSetUtilization(): number {
  const capacity = LARGE_SET_CAPACITY.maxWidth * LARGE_SET_CAPACITY.maxHeight;
  return largeSetTotalSourcePixels() / capacity;
}