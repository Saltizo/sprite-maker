/**
 * App reducer (SPEC §8.2: `useReducer`, pure). All platform side effects
 * (workers, localStorage, downloads) live in the provider/services; the
 * reducer only transforms data.
 */

import type { AppAction, AppSettings, AppState, SpriteEntry } from './types';
import { DEFAULT_SETTINGS } from './defaults';

export const INITIAL_STATE: AppState = {
  sprites: [],
  settings: DEFAULT_SETTINGS,
  pack: { status: 'idle' },
  ui: {
    selectedId: null,
    hoverId: null,
    overlays: true,
    settingsOpen: false,
    statusMessage: 'Drop images or a folder anywhere to begin.',
    memoryWarningDismissed: false,
  },
  project: null,
  importGeneration: 0,
};

export function reducer(state: AppState, action: AppAction): AppState {
  switch (action.type) {
    case 'settings/patch': {
      const settings = applySettingsPatch(state.settings, action.patch);
      if (settings === state.settings) return state;
      // A settings change is a new memory-pressure context: re-arm the
      // dismissable warning banner (SPEC §2-J6).
      return { ...state, settings, ui: { ...state.ui, memoryWarningDismissed: false } };
    }

    case 'settings/replace':
      return {
        ...state,
        settings: action.settings,
        ui: { ...state.ui, memoryWarningDismissed: false },
      };

    case 'import/started':
      return {
        ...state,
        pack: { status: 'idle' },
        ui: {
          ...state.ui,
          statusMessage: `Importing ${action.count} file${action.count === 1 ? '' : 's'}…`,
        },
      };

    case 'import/completed': {
      const okCount = action.entries.filter((entry) => entry.status !== 'error').length;
      const errorCount = action.entries.length - okCount;
      const message =
        errorCount > 0
          ? `Imported ${okCount} sprite${okCount === 1 ? '' : 's'}; ${errorCount} file${errorCount === 1 ? '' : 's'} failed.`
          : `Imported ${okCount} sprite${okCount === 1 ? '' : 's'}.`;
      return {
        ...state,
        sprites: action.entries,
        pack: { status: 'idle' },
        project: null,
        importGeneration: state.importGeneration + 1,
        ui: {
          ...state.ui,
          selectedId: null,
          hoverId: null,
          memoryWarningDismissed: false,
          statusMessage: `${message} ${action.message}`.trim(),
        },
      };
    }

    case 'import/failed':
      return { ...state, ui: { ...state.ui, statusMessage: action.message } };

    case 'sprite/toggleInclude': {
      const sprites = state.sprites.map((entry) =>
        entry.id === action.id ? { ...entry, included: !entry.included } : entry,
      );
      if (sprites === state.sprites) return state;
      return { ...state, sprites };
    }

    case 'sprite/setIncluded': {
      const ids = new Set(action.ids);
      const sprites = state.sprites.map((entry) =>
        ids.has(entry.id) ? { ...entry, included: action.included } : entry,
      );
      return { ...state, sprites };
    }

    case 'sprite/setAllIncluded': {
      // SPEC §3 select-all/none: flip inclusion for every packable row.
      // Error rows keep their disabled checkbox and stay excluded (they
      // carry no decoded pixels); statuses are never touched here.
      let changed = false;
      const sprites = state.sprites.map((entry) => {
        if (entry.status === 'error' || entry.included === action.included) return entry;
        changed = true;
        return { ...entry, included: action.included };
      });
      if (!changed) return state;
      return { ...state, sprites };
    }

    case 'ui/select':
      return { ...state, ui: { ...state.ui, selectedId: action.id } };

    case 'ui/hover':
      if (state.ui.hoverId === action.id) return state;
      return { ...state, ui: { ...state.ui, hoverId: action.id } };

    case 'ui/toggleOverlays':
      return { ...state, ui: { ...state.ui, overlays: !state.ui.overlays } };

    case 'ui/toggleSettings':
      return { ...state, ui: { ...state.ui, settingsOpen: !state.ui.settingsOpen } };

    case 'ui/status':
      return { ...state, ui: { ...state.ui, statusMessage: action.message } };

    case 'ui/dismissMemoryWarning':
      if (state.ui.memoryWarningDismissed) return state;
      return { ...state, ui: { ...state.ui, memoryWarningDismissed: true } };

    case 'pack/started':
      // A fresh run: drop any progress from a previous/superseded run.
      return { ...state, pack: { status: 'packing', error: undefined, progress: undefined } };

    case 'pack/progress': {
      // Only meaningful while a run is in flight; stale ticks (superseded
      // runs) are ignored rather than resurrecting the bar.
      if (state.pack.status !== 'packing') return state;
      // Monotonic percent: a mid-run fallback (worker → main-thread) starts
      // a fresh tracker at 0%, which must never rewind the visible bar.
      const previous = state.pack.progress;
      if (previous && action.progress.percent < previous.percent) {
        return {
          ...state,
          pack: {
            ...state.pack,
            progress: { ...action.progress, percent: previous.percent },
          },
        };
      }
      return { ...state, pack: { ...state.pack, progress: action.progress } };
    }

    case 'pack/reset':
      return { ...state, pack: { status: 'idle' } };

    case 'pack/succeeded': {
      // Refresh per-sprite statuses from the pack result (SPEC §3: ok /
      // trimmed badges). Only sprites included in this pack run change.
      const trimByName = new Map(action.output.sprites.map((sprite) => [sprite.name, sprite.trim.trimmed]));
      const sprites = state.sprites.map((entry) => {
        const trimmed = trimByName.get(entry.id);
        if (trimmed === undefined) return entry;
        return { ...entry, status: trimmed ? ('trimmed' as const) : ('ok' as const) };
      });

      const binCount = action.output.pack.bins.length;
      const placed = action.output.pack.bins.reduce(
        (sum, bin) => sum + bin.placements.length,
        0,
      );
      const unplaced = action.output.pack.unplaced.length;
      const message =
        `Packed ${placed} sprite${placed === 1 ? '' : 's'} into ${binCount} bin${binCount === 1 ? '' : 's'}` +
        (unplaced > 0 ? `; ${unplaced} could not be placed.` : '.');

      return {
        ...state,
        sprites,
        pack: { status: 'done', output: action.output },
        ui: { ...state.ui, statusMessage: message },
      };
    }

    case 'pack/failed':
      return {
        ...state,
        pack: { status: 'error', error: action.message },
        ui: { ...state.ui, statusMessage: `Packing failed: ${action.message}` },
      };

    case 'project/loaded':
      return {
        ...state,
        settings: action.settings,
        project: action.info,
        ui: {
          ...state.ui,
          statusMessage: `Loaded project "${action.info.fileName}" (${action.info.fileCount} file${action.info.fileCount === 1 ? '' : 's'}). Settings restored — drop your sprites again to pack them.`,
        },
      };

    default:
      return state;
  }
}

/** Merge a settings patch; returns the same object when nothing changed. */
export function applySettingsPatch(
  settings: AppSettings,
  patch: Partial<AppSettings>,
): AppSettings {
  let changed = false;
  const next: AppSettings = { ...settings };
  for (const key of Object.keys(patch) as Array<keyof AppSettings>) {
    const value = patch[key];
    if (value === undefined) continue;
    if (!sameSettingValue(next[key], value)) {
      changed = true;
    }
    // jsonFormats arrays are compared by value below; assign uniformly.
    (next as unknown as Record<string, unknown>)[key] = value;
  }
  return changed ? next : settings;
}

function sameSettingValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => item === b[index]);
  }
  return a === b;
}

/** Selector: entries eligible for packing (included + decoded). */
export function packableEntries(state: AppState): SpriteEntry[] {
  return state.sprites.filter((entry) => entry.included && entry.decoded !== undefined);
}
