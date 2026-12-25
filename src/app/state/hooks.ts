/**
 * App context + consumer hooks (SPEC §8.2). Kept in their own module so the
 * provider file exports only components (react-refresh fast-refresh rule).
 */

import { createContext, useContext } from 'react';
import type { FileInput } from '../../core/ingest/types';
import type { EnginePresetId } from '../../core/export/presets';
import type { AppAction, AppState, AppSettings } from './types';

export interface AppActions {
  importFiles(inputs: readonly FileInput[]): Promise<void>;
  updateSettings(patch: Partial<AppSettings>): void;
  replaceSettings(settings: AppSettings): void;
  /** Apply an engine preset (SPEC §2-J3): sets its default JSON format. */
  applyEnginePreset(presetId: EnginePresetId): void;
  /** Dismiss the memory-pressure warning banner (SPEC §2-J6). */
  dismissMemoryWarning(): void;
  toggleInclude(id: string): void;
  setIncluded(ids: readonly string[], included: boolean): void;
  /** SPEC §3 select-all/none: flip inclusion across every packable row. */
  setAllIncluded(included: boolean): void;
  select(id: string | null): void;
  hover(id: string | null): void;
  toggleOverlays(): void;
  toggleSettings(): void;
  setStatus(message: string): void;
  exportZip(): Promise<void>;
  saveProject(): void;
  loadProjectFile(file: File): Promise<void>;
}

export interface AppContextValue {
  state: AppState;
  dispatch: React.Dispatch<AppAction>;
  actions: AppActions;
}

export const AppContext = createContext<AppContextValue | null>(null);

/** Access the app state + actions (must be used inside `AppStateProvider`). */
export function useAppState(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error('useAppState must be used within AppStateProvider');
  return context;
}

/** Convenience: settings + update helper for form controls. */
export function useSettings() {
  const { state, actions } = useAppState();
  return { settings: state.settings, updateSettings: actions.updateSettings };
}