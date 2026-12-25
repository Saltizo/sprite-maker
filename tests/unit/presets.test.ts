/**
 * WP6 engine-preset unit tests (SPEC §2-J3): the three v1 presets, their
 * default JSON formats, README snippet content, and the pure `applyPreset`
 * helper (sets the format default, records the selection, never mutates).
 */

import { describe, expect, it } from 'vitest';
import {
  ENGINE_PRESETS,
  applyPreset,
  getEnginePreset,
  isEnginePresetId,
  type EnginePresetId,
} from '../../src/core/export/presets';

describe('ENGINE_PRESETS (SPEC §2-J3)', () => {
  it('ships exactly the three v1 presets with unique ids/labels', () => {
    expect(ENGINE_PRESETS.map((preset) => preset.id)).toEqual([
      'phaser3',
      'pixijs',
      'texturepacker-array',
    ]);
    const ids = new Set(ENGINE_PRESETS.map((preset) => preset.id));
    const labels = new Set(ENGINE_PRESETS.map((preset) => preset.label));
    expect(ids.size).toBe(3);
    expect(labels.size).toBe(3);
    for (const preset of ENGINE_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0);
      expect(preset.description.length).toBeGreaterThan(0);
      expect(preset.readmeBody.length).toBeGreaterThan(0);
    }
  });

  it('Phaser 3 and PixiJS default to the JSON Hash schema', () => {
    expect(getEnginePreset('phaser3').defaultJsonFormat).toBe('hash');
    expect(getEnginePreset('pixijs').defaultJsonFormat).toBe('hash');
  });

  it('TexturePacker preset defaults to the JSON Array schema', () => {
    expect(getEnginePreset('texturepacker-array').defaultJsonFormat).toBe('array');
  });

  it('README snippets reference the real loader APIs', () => {
    const phaser = getEnginePreset('phaser3').readmeBody;
    expect(phaser).toContain('this.load.atlas(');
    expect(phaser).toContain('atlas-1.png');
    expect(phaser).toContain('atlas-1.json');

    const pixi = getEnginePreset('pixijs').readmeBody;
    expect(pixi).toContain('Assets.load(');
    expect(pixi).toContain('pixi.js');

    const tp = getEnginePreset('texturepacker-array').readmeBody;
    expect(tp).toContain('JSON Array');
    expect(tp).toContain('filename');
    expect(tp).toContain('rotated');
  });
});

describe('isEnginePresetId', () => {
  it('accepts only the known ids', () => {
    expect(isEnginePresetId('phaser3')).toBe(true);
    expect(isEnginePresetId('texturepacker-array')).toBe(true);
    expect(isEnginePresetId('godot')).toBe(false);
    expect(isEnginePresetId('')).toBe(false);
    expect(isEnginePresetId(42)).toBe(false);
    expect(isEnginePresetId(null)).toBe(false);
    expect(isEnginePresetId(undefined)).toBe(false);
  });
});

describe('getEnginePreset', () => {
  it('returns the requested preset', () => {
    expect(getEnginePreset('pixijs').label).toBe('PixiJS');
  });

  it('falls back to the first preset for unknown ids', () => {
    const fallback = getEnginePreset('not-a-preset' as EnginePresetId);
    expect(fallback.id).toBe(ENGINE_PRESETS[0].id);
  });
});

describe('applyPreset (pure)', () => {
  const base = {
    layoutMode: 'shelf' as const,
    maxWidth: 1024,
    maxHeight: 1024,
    padding: 2,
    jsonFormats: ['hash' as const, 'array' as const],
    enginePreset: 'phaser3' as EnginePresetId,
  };

  it('sets the preset default JSON format and records the selection', () => {
    const next = applyPreset(base, 'texturepacker-array');
    expect(next.jsonFormats).toEqual(['array']);
    expect(next.enginePreset).toBe('texturepacker-array');
    // Other fields survive untouched.
    expect(next.maxWidth).toBe(1024);
    expect(next.layoutMode).toBe('shelf');
    expect(next.padding).toBe(2);
  });

  it('does not mutate the input settings', () => {
    const input = { ...base, jsonFormats: ['hash' as const] };
    const snapshot = { ...input, jsonFormats: [...input.jsonFormats] };
    applyPreset(input, 'pixijs');
    expect(input).toEqual(snapshot);
  });

  it('works on settings objects without an enginePreset field', () => {
    const minimal = { jsonFormats: ['hash' as const] };
    const next = applyPreset(minimal, 'phaser3');
    expect(next).toEqual({ jsonFormats: ['hash'], enginePreset: 'phaser3' });
  });

  it('selecting a different preset replaces the previous format choice', () => {
    // The preset sets the *default*; re-selecting re-applies it. A later
    // manual override (done via a plain settings patch) still sticks.
    let settings = applyPreset(base, 'texturepacker-array');
    expect(settings.jsonFormats).toEqual(['array']);
    settings = applyPreset(settings, 'phaser3');
    expect(settings.jsonFormats).toEqual(['hash']);
    expect(settings.enginePreset).toBe('phaser3');
  });
});
