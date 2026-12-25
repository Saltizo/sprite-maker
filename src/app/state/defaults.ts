/**
 * Settings defaults, sanitization, and localStorage persistence
 * (SPEC §6.4 / §2-J5: settings autosave and restore across reload).
 *
 * Everything loaded from storage/user input is sanitized and clamped with
 * the same bounds the packing core enforces, so a corrupt or outdated
 * stored document can never produce an invalid pack request.
 */

import {
  DEFAULT_PADDING,
  MAX_EXTRUDE,
  MAX_SCALE,
  MIN_EXTRUDE,
  MIN_SCALE,
} from '../../core/pack';
import type { PackLayoutMode } from '../../core/pack';
import type { AtlasJsonFormat } from '../../core/export/json';
import type { RenderImageFormat } from '../../core/render/types';
import { isEnginePresetId, type EnginePresetId } from '../../core/export/presets';
import type { AppSettings } from './types';

export const SETTINGS_STORAGE_KEY = 'sprite-maker:settings:v1';

/** SPEC defaults: trim on, padding 2, maxrects, 2048 cap, multi-bin on. */
export const DEFAULT_SETTINGS: AppSettings = {
  layoutMode: 'maxrects',
  maxWidth: 2048,
  maxHeight: 2048,
  padding: DEFAULT_PADDING,
  extrude: 0,
  allowRotation: false,
  scale: 1,
  nearestNeighbour: false,
  multiBin: true,
  trim: true,
  keepOriginalSize: false,
  jsonFormats: ['hash'],
  imageFormat: 'png',
  webpQuality: 0.9,
  enginePreset: 'phaser3',
  includeReadme: true,
  zipIncludeImages: true,
};

const LAYOUT_MODES: readonly PackLayoutMode[] = ['grid', 'shelf', 'maxrects'];
const JSON_FORMATS: readonly AtlasJsonFormat[] = ['hash', 'array'];

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function booleanOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Coerce an unknown value (localStorage JSON, project JSON settings) into
 * a valid `AppSettings`, clamping every numeric to the core's bounds and
 * falling back to defaults for anything unusable.
 */
export function sanitizeSettings(raw: unknown): AppSettings {
  if (raw === null || typeof raw !== 'object') return { ...DEFAULT_SETTINGS };
  const record = raw as Record<string, unknown>;
  const defaults = DEFAULT_SETTINGS;

  const layoutMode = LAYOUT_MODES.includes(record['layoutMode'] as PackLayoutMode)
    ? (record['layoutMode'] as PackLayoutMode)
    : defaults.layoutMode;

  const jsonFormatsRaw = record['jsonFormats'];
  const jsonFormats: AtlasJsonFormat[] = Array.isArray(jsonFormatsRaw)
    ? JSON_FORMATS.filter((format) => jsonFormatsRaw.includes(format))
    : [];

  const imageFormat = record['imageFormat'] === 'webp' ? 'webp' : 'png';

  const enginePresetRaw = record['enginePreset'];
  const enginePreset: EnginePresetId = isEnginePresetId(enginePresetRaw)
    ? enginePresetRaw
    : defaults.enginePreset;

  return {
    layoutMode,
    maxWidth: Math.max(1, Math.floor(finiteOr(record['maxWidth'], defaults.maxWidth))),
    maxHeight: Math.max(1, Math.floor(finiteOr(record['maxHeight'], defaults.maxHeight))),
    padding: Math.max(0, Math.floor(finiteOr(record['padding'], defaults.padding))),
    extrude: Math.min(
      MAX_EXTRUDE,
      Math.max(MIN_EXTRUDE, Math.floor(finiteOr(record['extrude'], defaults.extrude))),
    ),
    allowRotation: booleanOr(record['allowRotation'], defaults.allowRotation),
    scale: Math.min(MAX_SCALE, Math.max(MIN_SCALE, finiteOr(record['scale'], defaults.scale))),
    nearestNeighbour: booleanOr(record['nearestNeighbour'], defaults.nearestNeighbour),
    multiBin: booleanOr(record['multiBin'], defaults.multiBin),
    trim: booleanOr(record['trim'], defaults.trim),
    keepOriginalSize: booleanOr(record['keepOriginalSize'], defaults.keepOriginalSize),
    jsonFormats: jsonFormats.length > 0 ? jsonFormats : [...defaults.jsonFormats],
    imageFormat: imageFormat as RenderImageFormat,
    webpQuality: Math.min(1, Math.max(0, finiteOr(record['webpQuality'], defaults.webpQuality))),
    enginePreset,
    includeReadme: booleanOr(record['includeReadme'], defaults.includeReadme),
    zipIncludeImages: booleanOr(record['zipIncludeImages'], defaults.zipIncludeImages),
  };
}

/** Minimal storage surface (works with `localStorage` and tests). */
export interface SettingsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** In-memory fallback for hosts without localStorage (private mode, SSR). */
function memoryStorage(): SettingsStorage {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
  };
}

function globalStorage(): SettingsStorage {
  try {
    const storage = globalThis.localStorage;
    return storage ?? memoryStorage();
  } catch {
    // Access can throw in sandboxed/private contexts.
    return memoryStorage();
  }
}

/** Load + sanitize persisted settings (SPEC §2-J5 restore path). */
export function loadSettings(storage: SettingsStorage = globalStorage()): AppSettings {
  try {
    const text = storage.getItem(SETTINGS_STORAGE_KEY);
    if (!text) return { ...DEFAULT_SETTINGS };
    return sanitizeSettings(JSON.parse(text));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** Persist settings (best-effort; storage failures never break the app). */
export function saveSettings(
  settings: AppSettings,
  storage: SettingsStorage = globalStorage(),
): void {
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Quota/privacy errors are non-fatal for a settings autosave.
  }
}
