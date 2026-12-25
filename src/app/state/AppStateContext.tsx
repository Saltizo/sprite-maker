/**
 * App state provider (SPEC §8.2: React context + `useReducer`). Owns all
 * side effects: debounced live re-pack on settings/sprite changes
 * (SPEC §2-J2), localStorage settings autosave (SPEC §2-J5), import
 * orchestration, export, and project JSON save/load.
 *
 * Heavy paths are lazy: the import/pack/export services dynamically import
 * their core dependencies on first use (SPEC §7.6 bundle budget).
 */

import { useEffect, useMemo, useReducer, useRef, type ReactNode } from 'react';
import { applyPreset } from '../../core/export/presets';
import { DEFAULT_SETTINGS, loadSettings, sanitizeSettings, saveSettings } from './defaults';
import { INITIAL_STATE, packableEntries, reducer } from './reducer';
import { AppContext, type AppActions, type AppContextValue } from './hooks';
import { buildSpriteEntries } from './entries';
import { importFileInputs } from '../services/importService';
import { packEntries } from '../services/packService';
import { buildAtlasZip } from '../services/exportService';
import { buildProjectDocument, parseProjectJson, serializeProject } from '../services/projectService';
import { downloadBlob, downloadText } from '../services/download';

/** Debounce for live re-pack on setting changes (SPEC §2-J2: ~300 ms). */
export const REPACK_DEBOUNCE_MS = 300;

export function AppStateProvider({ children }: { children: ReactNode }): React.JSX.Element {
  const [state, dispatch] = useReducer(reducer, undefined, () => ({
    ...INITIAL_STATE,
    settings: loadSettings(),
  }));

  // Latest state for effect closures (the debounce timer must pack with the
  // settings/sprites current at fire time, not at schedule time).
  const stateRef = useRef(state);
  useEffect(() => {
    stateRef.current = state;
  });

  // Correlate pack runs so stale results (superseded by a newer run) are
  // dropped instead of clobbering fresher output.
  const packTokenRef = useRef(0);

  // Settings autosave (SPEC §6.4 / J5).
  useEffect(() => {
    saveSettings(state.settings);
  }, [state.settings]);

  // Fingerprint of everything that affects the pack output. Sprite *status*
  // changes (ok → trimmed after a pack) must NOT retrigger packing, so only
  // included+decoded names, the settings, and the import generation count.
  // Plain computation (not useMemo): the effect below keys on string
  // equality, so hover/UI-only re-renders never restart the debounce.
  const packFingerprint = JSON.stringify({
    settings: state.settings,
    included: packableEntries(state).map((entry) => entry.id),
    generation: state.importGeneration,
  });

  useEffect(() => {
    if (packableEntries(stateRef.current).length === 0) return undefined;

    const timer = window.setTimeout(() => {
      const token = ++packTokenRef.current;
      dispatch({ type: 'pack/started' });
      void (async () => {
        try {
          const output = await packEntries(
            stateRef.current.sprites,
            stateRef.current.settings,
            // WP7: incremental progress → reducer (token-guarded so a
            // superseded run can never drive the live progress bar).
            (progress) => {
              if (token !== packTokenRef.current) return;
              dispatch({ type: 'pack/progress', progress });
            },
          );
          if (token !== packTokenRef.current) return; // superseded
          dispatch({ type: 'pack/succeeded', output });
        } catch (err) {
          if (token !== packTokenRef.current) return;
          dispatch({
            type: 'pack/failed',
            message: err instanceof Error ? err.message : String(err),
          });
        }
      })();
    }, REPACK_DEBOUNCE_MS);

    return () => window.clearTimeout(timer);
  }, [packFingerprint]);

  const actions = useMemo<AppActions>(
    () => ({
      async importFiles(inputs) {
        if (inputs.length === 0) {
          dispatch({ type: 'import/failed', message: 'Nothing to import.' });
          return;
        }
        dispatch({ type: 'import/started', count: inputs.length });
        try {
          const result = await importFileInputs(inputs);
          const entries = buildSpriteEntries({
            sources: result.sources,
            decoded: result.decoded,
            errors: result.errors,
            thumbnails: result.thumbnails,
          });
          dispatch({
            type: 'import/completed',
            entries,
            message: 'Packing with current settings…',
          });
        } catch (err) {
          dispatch({
            type: 'import/failed',
            message: `Import failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },

      updateSettings(patch) {
        dispatch({ type: 'settings/patch', patch });
      },

      replaceSettings(settings) {
        dispatch({ type: 'settings/replace', settings: sanitizeSettings(settings) });
      },

      applyEnginePreset(presetId) {
        // SPEC §2-J3: a preset sets the JSON format *default* (and records
        // the selection for the README snippet). A later manual format
        // override in Settings → Output sticks — the preset is a starting
        // point, not a lock.
        const next = applyPreset(stateRef.current.settings, presetId);
        dispatch({
          type: 'settings/patch',
          patch: { jsonFormats: next.jsonFormats, enginePreset: next.enginePreset },
        });
      },

      dismissMemoryWarning() {
        dispatch({ type: 'ui/dismissMemoryWarning' });
      },

      toggleInclude(id) {
        dispatch({ type: 'sprite/toggleInclude', id });
      },

      setIncluded(ids, included) {
        dispatch({ type: 'sprite/setIncluded', ids, included });
      },

      setAllIncluded(included) {
        dispatch({ type: 'sprite/setAllIncluded', included });
      },

      select(id) {
        dispatch({ type: 'ui/select', id });
      },

      hover(id) {
        dispatch({ type: 'ui/hover', id });
      },

      toggleOverlays() {
        dispatch({ type: 'ui/toggleOverlays' });
      },

      toggleSettings() {
        dispatch({ type: 'ui/toggleSettings' });
      },

      setStatus(message) {
        dispatch({ type: 'ui/status', message });
      },

      async exportZip() {
        const current = stateRef.current;
        const output = current.pack.output;
        if (!output || output.atlases.length === 0) {
          dispatch({ type: 'ui/status', message: 'Nothing to export yet — pack some sprites first.' });
          return;
        }
        dispatch({ type: 'ui/status', message: 'Building ZIP…' });
        try {
          const { blob, fileCount } = await buildAtlasZip(output, {
            enginePresetId: current.settings.enginePreset,
            includeReadme: current.settings.includeReadme,
            zipIncludeImages: current.settings.zipIncludeImages,
          });
          downloadBlob(blob, 'sprite-maker-atlas.zip');
          dispatch({
            type: 'ui/status',
            message: `Exported ${fileCount} files as sprite-maker-atlas.zip.`,
          });
        } catch (err) {
          dispatch({
            type: 'ui/status',
            message: `Export failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },

      saveProject() {
        const current = stateRef.current;
        try {
          const doc = buildProjectDocument(current.settings, current.sprites);
          downloadText(serializeProject(doc), 'sprite-maker-project.json');
          dispatch({
            type: 'ui/status',
            message: `Saved project with ${doc.files.length} file${doc.files.length === 1 ? '' : 's'} (names only, no pixels).`,
          });
        } catch (err) {
          dispatch({
            type: 'ui/status',
            message: `Project save failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },

      async loadProjectFile(file) {
        try {
          const text = await file.text();
          const doc = parseProjectJson(text);
          dispatch({
            type: 'project/loaded',
            info: { fileName: file.name, fileCount: doc.files.length },
            settings: { ...DEFAULT_SETTINGS, ...sanitizeSettings(doc.settings) },
          });
        } catch (err) {
          dispatch({
            type: 'import/failed',
            message: `Project load failed: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      },
    }),
    [],
  );

  const value = useMemo<AppContextValue>(
    () => ({ state, dispatch, actions }),
    [state, actions],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}
