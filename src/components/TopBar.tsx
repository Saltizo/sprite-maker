/**
 * Top bar (SPEC §3): app heading, import entry points (files / folder /
 * ZIP), engine preset selector (SPEC §2-J3), overlay toggle, project JSON
 * save/load, and the primary Export ZIP action.
 *
 * The import menu is a small ARIA menu: click to open, Escape or an
 * outside click closes it, selection returns focus to the trigger.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { FileInput } from '../core/ingest/types';
import {
  directoryPickerSupported,
  fileInputsFromFileList,
  pickDirectoryFiles,
} from '../core/ingest/acquisition';
import { ENGINE_PRESETS, type EnginePresetId } from '../core/export/presets';
import { useAppState } from '../app/state/hooks';

const IMAGE_ACCEPT =
  'image/png,image/jpeg,image/webp,image/gif,image/bmp,image/avif,image/svg+xml';

export function TopBar() {
  const { state, actions } = useAppState();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const imagesInputRef = useRef<HTMLInputElement>(null);
  const zipInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const projectInputRef = useRef<HTMLInputElement>(null);

  const closeMenu = useCallback((restoreFocus = true) => {
    setMenuOpen(false);
    if (restoreFocus) triggerRef.current?.focus();
  }, []);

  // Escape + outside-click close the menu.
  useEffect(() => {
    if (!menuOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeMenu();
    };
    const onPointerDown = (event: PointerEvent) => {
      const node = menuRef.current;
      if (node && !node.contains(event.target as Node)) closeMenu(false);
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [menuOpen, closeMenu]);

  const importInputs = useCallback(
    async (inputs: readonly FileInput[]) => {
      await actions.importFiles(inputs);
    },
    [actions],
  );

  const openImages = () => {
    closeMenu();
    imagesInputRef.current?.click();
  };

  const openZip = () => {
    closeMenu();
    zipInputRef.current?.click();
  };

  const openFolder = async () => {
    closeMenu();
    if (directoryPickerSupported()) {
      const inputs = await pickDirectoryFiles();
      if (inputs.length === 0) {
        // Either cancelled or an empty folder — say so instead of importing.
        actions.setStatus('Folder import cancelled (or the folder was empty).');
        return;
      }
      await importInputs(inputs);
      return;
    }
    // Fallback: classic webkitdirectory input.
    folderInputRef.current?.click();
  };

  const onFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.target.files;
    if (files && files.length > 0) void importInputs(fileInputsFromFileList(files));
    event.target.value = ''; // allow re-picking the same file
  };

  const onSaveProject = () => actions.saveProject();

  const onLoadProject = () => projectInputRef.current?.click();

  const onProjectFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (file) void actions.loadProjectFile(file);
    event.target.value = '';
  };

  return (
    <header className="topbar">
      <h1 className="topbar-title">sprite-maker</h1>

      <div className="topbar-actions">
        <div className="import-menu" ref={menuRef}>
          <button
            type="button"
            className="btn btn-primary"
            ref={triggerRef}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-label="Import sprites"
            onClick={() => setMenuOpen((open) => !open)}
          >
            Import
          </button>
          {menuOpen && (
            <div className="import-menu-list" role="menu" aria-label="Import sources">
              <button type="button" role="menuitem" onClick={openImages}>
                Image files…
              </button>
              <button type="button" role="menuitem" onClick={openZip}>
                ZIP archive…
              </button>
              <button type="button" role="menuitem" onClick={() => void openFolder()}>
                Folder…
              </button>
            </div>
          )}
        </div>

        {/* Engine presets (SPEC §2-J3 / §3): drive the JSON format default
            and the README wiring snippet. The format can still be overridden
            afterwards in Settings → Output. */}
        <label className="preset-select">
          <span className="visually-hidden">Engine preset</span>
          <select
            aria-label="Engine preset"
            value={state.settings.enginePreset}
            title="Sets the JSON format default and the README wiring snippet. Override the format in Settings → Output."
            onChange={(event) =>
              actions.applyEnginePreset(event.target.value as EnginePresetId)
            }
          >
            {ENGINE_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.label}
              </option>
            ))}
          </select>
        </label>

        <button
          type="button"
          className="btn"
          aria-pressed={state.ui.overlays}
          title="Toggle frame outlines and labels"
          onClick={actions.toggleOverlays}
        >
          Overlays
        </button>

        <button type="button" className="btn" onClick={onSaveProject}>
          Save project
        </button>
        <button type="button" className="btn" onClick={onLoadProject}>
          Load project
        </button>

        <button
          type="button"
          className="btn btn-accent"
          onClick={() => void actions.exportZip()}
          disabled={state.pack.status !== 'done'}
          title={
            state.pack.status === 'done'
              ? 'Download atlas images + JSON metadata as a ZIP'
              : 'Pack some sprites first'
          }
        >
          Export ZIP
        </button>

        <button
          type="button"
          className="btn settings-toggle"
          aria-expanded={state.ui.settingsOpen}
          aria-controls="settings-panel"
          onClick={actions.toggleSettings}
        >
          Settings
        </button>
      </div>

      {/* Hidden acquisition inputs (SPEC §4). */}
      <input
        ref={imagesInputRef}
        type="file"
        multiple
        accept={IMAGE_ACCEPT}
        data-testid="import-images"
        className="visually-hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={onFileInputChange}
      />
      <input
        ref={zipInputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        data-testid="import-zip"
        className="visually-hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={onFileInputChange}
      />
      {/* Classic folder fallback (no showDirectoryPicker). The attribute is
          set imperatively because React's TS types do not declare it. */}
      <input
        ref={(node) => {
          folderInputRef.current = node;
          node?.setAttribute('webkitdirectory', '');
        }}
        type="file"
        multiple
        className="visually-hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={onFileInputChange}
      />
      <input
        ref={projectInputRef}
        type="file"
        accept=".json,application/json"
        className="visually-hidden"
        aria-hidden="true"
        tabIndex={-1}
        onChange={onProjectFileChange}
      />
    </header>
  );
}