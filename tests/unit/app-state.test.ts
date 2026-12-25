/**
 * WP5 state-layer unit tests: pure reducer, settings sanitization +
 * persistence, sprite-entry construction (J6 isolation), and atlas stats.
 */

import { describe, expect, it } from 'vitest';
import { INITIAL_STATE, applySettingsPatch, packableEntries, reducer } from '../../src/app/state/reducer';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  loadSettings,
  sanitizeSettings,
  saveSettings,
  type SettingsStorage,
} from '../../src/app/state/defaults';
import { buildSpriteEntries } from '../../src/app/state/entries';
import { computeAtlasStats, formatBytes } from '../../src/app/state/stats';
import type { PackAtlasOutput } from '../../src/core/pack-client';
import type { SpriteEntry } from '../../src/app/state/types';

function memoryStorage(initial?: Record<string, string>): SettingsStorage & {
  dump: () => Record<string, string>;
} {
  const map = new Map(Object.entries(initial ?? {}));
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    dump: () => Object.fromEntries(map),
  };
}

const ENTRY: SpriteEntry = {
  id: 'slime',
  name: 'enemies/slime',
  fileName: 'slime.png',
  relativePath: 'enemies/slime.png',
  sourceBytes: 1234,
  status: 'ok',
  included: true,
  width: 32,
  height: 32,
};

describe('settings persistence (SPEC §6.4 / J5)', () => {
  it('sanitizes garbage into valid clamped settings', () => {
    const settings = sanitizeSettings({
      layoutMode: 'diagonal',
      maxWidth: -5,
      extrude: 99,
      scale: 42,
      webpQuality: 3,
      jsonFormats: ['hash', 'bogus', 'array'],
      imageFormat: 'tiff',
      trim: 'yes',
    });
    expect(settings.layoutMode).toBe(DEFAULT_SETTINGS.layoutMode);
    expect(settings.maxWidth).toBe(1);
    expect(settings.extrude).toBe(4); // clamped to MAX_EXTRUDE
    expect(settings.scale).toBe(4); // clamped to MAX_SCALE
    expect(settings.webpQuality).toBe(1);
    expect(settings.jsonFormats).toEqual(['hash', 'array']);
    expect(settings.imageFormat).toBe('png');
    expect(settings.trim).toBe(true); // non-boolean → default
  });

  it('sanitizes WP6 preset + ZIP-content fields', () => {
    const invalid = sanitizeSettings({
      ...DEFAULT_SETTINGS,
      enginePreset: 'godot',
      includeReadme: 'no',
      zipIncludeImages: 0,
    });
    expect(invalid.enginePreset).toBe(DEFAULT_SETTINGS.enginePreset);
    expect(invalid.includeReadme).toBe(true); // non-boolean → default
    expect(invalid.zipIncludeImages).toBe(true);

    const kept = sanitizeSettings({
      ...DEFAULT_SETTINGS,
      enginePreset: 'texturepacker-array',
      includeReadme: false,
      zipIncludeImages: false,
    });
    expect(kept.enginePreset).toBe('texturepacker-array');
    expect(kept.includeReadme).toBe(false);
    expect(kept.zipIncludeImages).toBe(false);
  });

  it('round-trips through a storage implementation', () => {
    const storage = memoryStorage();
    const settings = sanitizeSettings({ ...DEFAULT_SETTINGS, layoutMode: 'shelf', scale: 2 });
    saveSettings(settings, storage);
    expect(loadSettings(storage)).toEqual(settings);
    expect(storage.dump()[SETTINGS_STORAGE_KEY]).toBeDefined();
  });

  it('falls back to defaults on corrupt storage and missing keys', () => {
    expect(loadSettings(memoryStorage({ [SETTINGS_STORAGE_KEY]: '{not json' }))).toEqual(
      DEFAULT_SETTINGS,
    );
    expect(loadSettings(memoryStorage())).toEqual(DEFAULT_SETTINGS);
  });

  it('survives storage that throws (private mode)', () => {
    const hostile: SettingsStorage = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
    };
    expect(loadSettings(hostile)).toEqual(DEFAULT_SETTINGS);
    expect(() => saveSettings(DEFAULT_SETTINGS, hostile)).not.toThrow();
  });
});

describe('applySettingsPatch', () => {
  it('returns the same object when nothing changed', () => {
    expect(applySettingsPatch(DEFAULT_SETTINGS, { padding: DEFAULT_SETTINGS.padding })).toBe(
      DEFAULT_SETTINGS,
    );
  });

  it('compares jsonFormats by value', () => {
    const patched = applySettingsPatch(DEFAULT_SETTINGS, { jsonFormats: ['hash'] });
    expect(patched).toBe(DEFAULT_SETTINGS); // same content → same reference
    const both = applySettingsPatch(DEFAULT_SETTINGS, { jsonFormats: ['hash', 'array'] });
    expect(both).not.toBe(DEFAULT_SETTINGS);
    expect(both.jsonFormats).toEqual(['hash', 'array']);
  });
});

describe('reducer', () => {
  it('toggleInclude flips a single entry', () => {
    const state = { ...INITIAL_STATE, sprites: [ENTRY] };
    const next = reducer(state, { type: 'sprite/toggleInclude', id: 'slime' });
    expect(next.sprites[0]?.included).toBe(false);
    // Original untouched (purity).
    expect(state.sprites[0]?.included).toBe(true);
  });

  it('setIncluded applies to the given ids only', () => {
    const other: SpriteEntry = { ...ENTRY, id: 'bat', name: 'bat' };
    const state = { ...INITIAL_STATE, sprites: [ENTRY, other] };
    const next = reducer(state, { type: 'sprite/setIncluded', ids: ['bat'], included: false });
    expect(next.sprites.map((s) => s.included)).toEqual([true, false]);
  });

  it('setAllIncluded flips every packable row, leaves error rows excluded (review D2)', () => {
    const bat: SpriteEntry = { ...ENTRY, id: 'bat', name: 'bat', included: false };
    const broken: SpriteEntry = {
      ...ENTRY,
      id: 'broken',
      name: 'broken',
      status: 'error',
      included: false,
    };
    const state = { ...INITIAL_STATE, sprites: [ENTRY, bat, broken] };

    // "Select none": inclusion cleared across all packable rows; statuses
    // (and the error row's disabled state) are never touched here.
    const cleared = reducer(state, { type: 'sprite/setAllIncluded', included: false });
    expect(cleared.sprites.map((s) => s.included)).toEqual([false, false, false]);
    expect(cleared.sprites.map((s) => s.status)).toEqual(['ok', 'ok', 'error']);

    // "Select all": packable rows re-included; the error row stays excluded.
    const selected = reducer(cleared, { type: 'sprite/setAllIncluded', included: true });
    expect(selected.sprites.map((s) => s.included)).toEqual([true, true, false]);

    // Purity: the pre-action state is untouched.
    expect(state.sprites.map((s) => s.included)).toEqual([true, false, false]);
  });

  it('setAllIncluded returns the same reference when nothing changes', () => {
    const state = { ...INITIAL_STATE, sprites: [ENTRY] };
    expect(reducer(state, { type: 'sprite/setAllIncluded', included: true })).toBe(state);
  });

  it('pack/succeeded updates per-sprite trim statuses', () => {
    const output = {
      pack: {
        mode: 'maxrects',
        bins: [
          {
            index: 0,
            width: 64,
            height: 64,
            placements: [{ sourceIndex: 0, x: 0, y: 0, width: 30, height: 30, rotated: false }],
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
      sprites: [
        {
          name: 'slime',
          trim: { rect: { x: 1, y: 1, w: 30, h: 30 }, trimmed: true, sourceWidth: 32, sourceHeight: 32 },
          keepOriginalSize: false,
        },
      ],
      atlases: [],
      strategy: 'worker',
    } as unknown as PackAtlasOutput;

    const state = { ...INITIAL_STATE, sprites: [{ ...ENTRY, status: 'ok' as const }] };
    const next = reducer(state, { type: 'pack/succeeded', output });
    expect(next.pack.status).toBe('done');
    expect(next.sprites[0]?.status).toBe('trimmed');
    expect(next.ui.statusMessage).toContain('Packed 1 sprite into 1 bin');
  });

  it('import/completed bumps the generation so identical re-imports re-pack', () => {
    const state = { ...INITIAL_STATE, importGeneration: 3 };
    const next = reducer(state, { type: 'import/completed', entries: [ENTRY], message: 'ok' });
    expect(next.importGeneration).toBe(4);
    expect(next.pack.status).toBe('idle');
    expect(next.project).toBeNull();
  });

  it('ui/dismissMemoryWarning hides the banner once (WP6, SPEC §2-J6)', () => {
    const state = { ...INITIAL_STATE, ui: { ...INITIAL_STATE.ui, memoryWarningDismissed: false } };
    const dismissed = reducer(state, { type: 'ui/dismissMemoryWarning' });
    expect(dismissed.ui.memoryWarningDismissed).toBe(true);
    // Dismissing twice is a no-op (same reference).
    expect(reducer(dismissed, { type: 'ui/dismissMemoryWarning' })).toBe(dismissed);
  });

  it('settings changes and new imports re-arm the dismissed banner', () => {
    const dismissed = reducer(
      { ...INITIAL_STATE, ui: { ...INITIAL_STATE.ui, memoryWarningDismissed: true } },
      { type: 'ui/dismissMemoryWarning' },
    );
    expect(dismissed.ui.memoryWarningDismissed).toBe(true);

    // A settings patch that changes something re-arms it…
    const patched = reducer(dismissed, { type: 'settings/patch', patch: { padding: 7 } });
    expect(patched.ui.memoryWarningDismissed).toBe(false);

    // …while a no-op patch leaves the dismissal intact.
    const noop = reducer(dismissed, { type: 'settings/patch', patch: { padding: DEFAULT_SETTINGS.padding } });
    expect(noop).toBe(dismissed);

    // A fresh import re-arms it too.
    const reimported = reducer(dismissed, {
      type: 'import/completed',
      entries: [ENTRY],
      message: 'ok',
    });
    expect(reimported.ui.memoryWarningDismissed).toBe(false);

    // settings/replace re-arms as well.
    const replaced = reducer(dismissed, {
      type: 'settings/replace',
      settings: { ...DEFAULT_SETTINGS, padding: 3 },
    });
    expect(replaced.ui.memoryWarningDismissed).toBe(false);
  });

  it('packableEntries filters to included + decoded', () => {
    const excluded: SpriteEntry = { ...ENTRY, id: 'x', included: false };
    const undecoded: SpriteEntry = { ...ENTRY, id: 'y', decoded: undefined };
    const state = { ...INITIAL_STATE, sprites: [ENTRY, excluded, undecoded] };
    // ENTRY has no `decoded` here either — give it one:
    state.sprites[0] = { ...ENTRY, decoded: {} as SpriteEntry['decoded'] };
    expect(packableEntries(state).map((s) => s.id)).toEqual(['slime']);
  });
});

describe('buildSpriteEntries (SPEC §2-J6)', () => {
  it('maps decoded sources to entries and unmatched errors to error rows', () => {
    const entries = buildSpriteEntries({
      sources: [
        {
          name: 'good',
          fileName: 'good.png',
          relativePath: 'good.png',
          size: 10,
          width: 8,
          height: 8,
        } as never,
      ],
      decoded: [
        {
          name: 'good',
          fileName: 'good.png',
          width: 8,
          height: 8,
          pixels: {} as ImageBitmap,
        },
      ],
      errors: [
        {
          code: 'non-image',
          fileName: 'bad.txt',
          message: 'File "bad.txt" is not a supported image type',
        },
      ],
      thumbnails: new Map([['good', 'data:image/png;base64,xx']]),
    });

    expect(entries).toHaveLength(2);
    const good = entries.find((e) => e.id === 'good');
    expect(good?.status).toBe('ok');
    expect(good?.thumbnail).toBe('data:image/png;base64,xx');
    expect(good?.width).toBe(8);

    const bad = entries.find((e) => e.status === 'error');
    expect(bad?.fileName).toBe('bad.txt');
    expect(bad?.included).toBe(false);
    expect(bad?.errorMessage).toContain('not a supported image type');
  });

  it('a source whose decode failed becomes an error entry, batch continues', () => {
    const entries = buildSpriteEntries({
      sources: [
        {
          name: 'broken',
          fileName: 'broken.png',
          relativePath: 'broken.png',
          size: 4,
          width: 0,
          height: 0,
        } as never,
      ],
      decoded: [],
      errors: [
        {
          code: 'decode-failed',
          fileName: 'broken.png',
          name: 'broken',
          message: 'Could not decode',
        },
      ],
      thumbnails: new Map(),
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.status).toBe('error');
    expect(entries[0]?.included).toBe(false);
  });
});

describe('atlas stats', () => {
  const output = {
    pack: {
      mode: 'maxrects',
      bins: [
        {
          index: 0,
          width: 100,
          height: 100,
          placements: [
            { sourceIndex: 0, x: 0, y: 0, width: 50, height: 50, rotated: false },
            { sourceIndex: 1, x: 50, y: 0, width: 50, height: 50, rotated: false },
          ],
        },
      ],
      unplaced: [{ sourceIndex: 2, name: 'overflow' }],
      warnings: [],
      padding: 0,
      extrude: 0,
      scale: 1,
      nearestNeighbour: false,
      allowRotation: false,
    },
    sprites: [],
    atlases: [
      {
        number: 1,
        width: 100,
        height: 100,
        imageName: 'atlas-1.png',
        image: new Blob(),
      },
    ],
    strategy: 'worker',
  } as unknown as PackAtlasOutput;

  it('computes occupancy, counts, and raw memory', () => {
    const stats = computeAtlasStats(output);
    expect(stats.binCount).toBe(1);
    expect(stats.spriteCount).toBe(2);
    expect(stats.unplacedCount).toBe(1);
    expect(stats.bins[0]?.occupancyPct).toBe(50); // 2×2500 / 10000
    expect(stats.occupancyPct).toBe(50);
    expect(stats.rawMemoryBytes).toBe(100 * 100 * 4);
    expect(stats.bins[0]?.imageName).toBe('atlas-1.png');
  });

  it('formats bytes readably', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB');
  });
});