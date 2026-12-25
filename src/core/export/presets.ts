/**
 * Engine presets (SPEC §2-J3, §3 top bar): the three v1 presets drive the
 * JSON format selection and the per-engine README wiring snippet that ships
 * in the export bundle (SPEC §6.4).
 *
 * Pure data + tiny helpers — framework-free, DOM-free, so any host (web UI,
 * future CLI) can reuse them (SPEC §8.3).
 *
 * Interaction rule (documented in the UI): selecting a preset sets the
 * JSON format *default* for the bundle; the user can still override the
 * format afterwards in Settings → Output. The preset selection itself
 * persists (settings autosave, SPEC §6.4).
 */

import type { AtlasJsonFormat } from './json';

/** The three v1 engine presets (SPEC §2-J3). */
export type EnginePresetId = 'phaser3' | 'pixijs' | 'texturepacker-array';

/** One engine preset: metadata + the README body for its wiring snippet. */
export interface EnginePreset {
  id: EnginePresetId;
  /** Selector label (SPEC §3 top bar). */
  label: string;
  /** JSON schema the preset selects by default (SPEC §6.2). */
  defaultJsonFormat: AtlasJsonFormat;
  /** One-liner for the selector tooltip / docs. */
  description: string;
  /**
   * README body (markdown) placed under "## Engine wiring — <label>" in the
   * generated bundle README. Kept short and current; fenced code where the
   * engine has a real loader API.
   */
  readmeBody: string;
}

export const ENGINE_PRESETS: readonly EnginePreset[] = [
  {
    id: 'phaser3',
    label: 'Phaser 3',
    defaultJsonFormat: 'hash',
    description: 'Phaser 3 atlas loader (JSON Hash schema).',
    readmeBody: [
      'Load the atlas pair with the built-in Phaser 3 loader, then address',
      'frames by name (JSON Hash schema):',
      '',
      '```js',
      "this.load.atlas('atlas', 'atlas-1.png', 'atlas-1.json');",
      '// later, in a scene:',
      "this.add.sprite(400, 300, 'atlas', 'hero_idle_0');",
      '```',
    ].join('\n'),
  },
  {
    id: 'pixijs',
    label: 'PixiJS',
    defaultJsonFormat: 'hash',
    description: 'PixiJS Assets loader (JSON Hash schema).',
    readmeBody: [
      'PixiJS auto-detects the TexturePacker JSON atlas format via',
      '`Assets.load` (JSON Hash schema):',
      '',
      '```js',
      "import { Assets, Sprite } from 'pixi.js';",
      '',
      "const atlas = await Assets.load('atlas-1.json');",
      "const sprite = new Sprite(atlas.textures['hero_idle_0']);",
      '```',
    ].join('\n'),
  },
  {
    id: 'texturepacker-array',
    label: 'TexturePacker JSON Array',
    defaultJsonFormat: 'array',
    description: 'TexturePacker JSON Array schema — any engine with a loader.',
    readmeBody: [
      'The bundle carries the **JSON Array** schema (TexturePacker-compatible).',
      'Each entry is one sprite:',
      '',
      '- `frame`: `{ x, y, w, h }` rectangle in the atlas image (`w`/`h` are',
      '  pre-rotation dimensions).',
      '- `rotated`: `true` when stored 90° CW — the atlas footprint is then',
      '  `frame.h` wide by `frame.w` tall.',
      '- `trimmed`, `spriteSourceSize`, `sourceSize`: trim offset, trimmed size',
      '  and original size (TexturePacker semantics).',
      '- `filename`: the original source file name.',
      '',
      'Any engine with a TexturePacker JSON Array importer consumes this as-is;',
      'otherwise map the fields directly in a few lines of loader glue.',
    ].join('\n'),
  },
];

/** Type guard for stored/unknown preset ids. */
export function isEnginePresetId(value: unknown): value is EnginePresetId {
  return typeof value === 'string' && ENGINE_PRESETS.some((preset) => preset.id === value);
}

/** Look up a preset; falls back to the first one for unknown ids. */
export function getEnginePreset(id: EnginePresetId): EnginePreset {
  return ENGINE_PRESETS.find((preset) => preset.id === id) ?? ENGINE_PRESETS[0];
}

/**
 * Settings shape `applyPreset` needs (structural — works with `AppSettings`
 * and any future host's settings object without importing app types).
 */
export interface PresetApplicableSettings {
  jsonFormats: AtlasJsonFormat[];
  enginePreset?: EnginePresetId;
}

/**
 * Apply an engine preset to settings: selects the preset's default JSON
 * format and records the preset id. Pure — returns a new object; the caller
 * decides whether an explicit user format override afterwards sticks (it
 * does: the preset only sets the default).
 */
export function applyPreset<T extends PresetApplicableSettings>(
  settings: T,
  presetId: EnginePresetId,
): T {
  const preset = getEnginePreset(presetId);
  return {
    ...settings,
    jsonFormats: [preset.defaultJsonFormat],
    enginePreset: preset.id,
  };
}
