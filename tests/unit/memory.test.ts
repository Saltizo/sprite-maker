/**
 * WP6 memory-pressure trigger tests (SPEC §2-J6 / §7.6): the pure
 * `computeMemoryPressureWarning` heuristic that drives the dismissable
 * banner — threshold approach (single-bin), over-capacity, and the
 * raw-RGBA memory ceiling.
 */

import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MEMORY_THRESHOLD,
  DEFAULT_MEMORY_WARN_BYTES,
  computeMemoryPressureWarning,
  type MemoryPressureSettings,
} from '../../src/app/state/memory';
import type { SpriteEntry } from '../../src/app/state/types';

/** Minimal sprite entry with the fields the heuristic reads. */
function entry(width: number, height: number, overrides: Partial<SpriteEntry> = {}): SpriteEntry {
  return {
    id: `sprite-${width}x${height}-${Math.random().toString(36).slice(2)}`,
    name: 'sprite',
    fileName: 'sprite.png',
    relativePath: 'sprite.png',
    sourceBytes: 1024,
    status: 'ok',
    included: true,
    width,
    height,
    ...overrides,
  };
}

const SETTINGS: MemoryPressureSettings = {
  maxWidth: 2048,
  maxHeight: 2048,
  multiBin: true,
  scale: 1,
};

describe('computeMemoryPressureWarning (SPEC §2-J6)', () => {
  it('returns null for an empty set', () => {
    expect(computeMemoryPressureWarning([], SETTINGS)).toBeNull();
  });

  it('ignores excluded and error entries', () => {
    const huge = entry(4096, 4096, { included: false });
    const broken = entry(4096, 4096, { status: 'error' });
    expect(computeMemoryPressureWarning([huge, broken], SETTINGS)).toBeNull();
  });

  it('stays quiet for a comfortable set', () => {
    const sprites = [entry(64, 64), entry(32, 32), entry(16, 16)];
    expect(computeMemoryPressureWarning(sprites, SETTINGS)).toBeNull();
  });

  it('warns when a single-bin set approaches capacity (multiBin off)', () => {
    // 4 × 100×100 = 40 000 px vs 200×200 = 40 000 px capacity → 100 %.
    const sprites = Array.from({ length: 4 }, () => entry(100, 100));
    const singleBin: MemoryPressureSettings = {
      maxWidth: 200,
      maxHeight: 200,
      multiBin: false,
      scale: 1,
    };
    const warning = computeMemoryPressureWarning(sprites, singleBin);
    expect(warning).not.toBeNull();
    expect(warning?.utilization).toBeGreaterThan(DEFAULT_MEMORY_THRESHOLD);
    // Exactly at capacity (not over) → "approaching" wording.
    expect(warning?.message).toContain('approaching the limit');
    expect(warning?.message).toContain('200×200');
  });

  it('uses the over-capacity wording when the set cannot fit', () => {
    // 2 × 200×200 = 80 000 px vs 40 000 px capacity → 200 %.
    const sprites = [entry(200, 200), entry(200, 200)];
    const singleBin: MemoryPressureSettings = {
      maxWidth: 200,
      maxHeight: 200,
      multiBin: false,
      scale: 1,
    };
    const warning = computeMemoryPressureWarning(sprites, singleBin);
    expect(warning).not.toBeNull();
    expect(warning?.utilization).toBeGreaterThan(1);
    expect(warning?.message).toContain('does not fit one bin');
    expect(warning?.message).toContain('multi-bin');
  });

  it('does not warn on threshold approach when multi-bin is on', () => {
    // Same 100 % utilisation, but multi-bin packing is allowed: the raw
    // footprint is still tiny, so nothing to say.
    const sprites = Array.from({ length: 4 }, () => entry(100, 100));
    const multiBin: MemoryPressureSettings = {
      maxWidth: 200,
      maxHeight: 200,
      multiBin: true,
      scale: 1,
    };
    expect(computeMemoryPressureWarning(sprites, multiBin)).toBeNull();
  });

  it('scales sprite pixels before estimating (scale option)', () => {
    const sprites = [entry(64, 64)];
    const small: MemoryPressureSettings = { maxWidth: 128, maxHeight: 128, multiBin: false, scale: 1 };
    // 4 096 px vs 16 384 px capacity → 25 %: quiet.
    expect(computeMemoryPressureWarning(sprites, small)).toBeNull();
    // Scale 2 → 16 384 px = 100 % of capacity: warns.
    const scaled = { ...small, scale: 2 };
    const warning = computeMemoryPressureWarning(sprites, scaled);
    expect(warning).not.toBeNull();
    expect(warning?.utilization).toBeCloseTo(1, 5);
  });

  it('honours a custom threshold option', () => {
    const sprites = [entry(100, 100)];
    const settings: MemoryPressureSettings = {
      maxWidth: 400,
      maxHeight: 400,
      multiBin: false,
      scale: 1,
    };
    // 10 000 / 160 000 = 6.25 %: quiet at the default 90 % threshold…
    expect(computeMemoryPressureWarning(sprites, settings)).toBeNull();
    // …but a 5 % threshold trips it.
    const warning = computeMemoryPressureWarning(sprites, settings, { threshold: 0.05 });
    expect(warning).not.toBeNull();
  });

  it('warns on the raw-RGBA memory ceiling (multi-bin, injected budget)', () => {
    // 100 sprites × 1024×1024 = ~100 M px → ~400 MB raw at 4 bytes/px.
    const sprites = Array.from({ length: 100 }, () => entry(1024, 1024));
    const big: MemoryPressureSettings = {
      maxWidth: 2048,
      maxHeight: 2048,
      multiBin: true,
      scale: 1,
    };
    const warning = computeMemoryPressureWarning(sprites, big, { warnBytes: 64 * 1024 * 1024 });
    expect(warning).not.toBeNull();
    expect(warning?.estimatedRawBytes).toBeGreaterThan(64 * 1024 * 1024);
    expect(warning?.estimatedBins).toBeGreaterThan(1);
    expect(warning?.message).toContain('raw RGBA');
  });

  it('defaults the raw-memory ceiling to 256 MB and stays quiet below it', () => {
    expect(DEFAULT_MEMORY_WARN_BYTES).toBe(256 * 1024 * 1024);
    // ~4 bins × 2048² × 4 B = 64 MB: below the default ceiling.
    const sprites = Array.from({ length: 4 }, () => entry(2048, 2048));
    expect(computeMemoryPressureWarning(sprites, SETTINGS)).toBeNull();
  });

  it('reports the estimated raw bytes and bin count', () => {
    // 3 × 200×200 px vs 200×200 capacity → 3 bins → 480 000 raw bytes.
    // multi-bin on, so only the (injected, tiny) memory ceiling trips it.
    const sprites = [entry(200, 200), entry(200, 200), entry(200, 200)];
    const settings: MemoryPressureSettings = {
      maxWidth: 200,
      maxHeight: 200,
      multiBin: true,
      scale: 1,
    };
    const warning = computeMemoryPressureWarning(sprites, settings, { warnBytes: 1000 });
    expect(warning).not.toBeNull();
    expect(warning?.estimatedBins).toBe(3);
    expect(warning?.estimatedRawBytes).toBe(3 * 200 * 200 * 4);
  });
});
