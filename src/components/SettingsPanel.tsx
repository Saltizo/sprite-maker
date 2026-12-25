/**
 * Settings panel (SPEC §3 right pane / §5–§6 options): every packing knob
 * in one place. Changes flow through `actions.updateSettings`, which the
 * provider debounces (~300 ms) into a live re-pack and autosaves to
 * localStorage (SPEC §2-J2/J5).
 *
 * Below ~900 px the pane becomes a collapsible drawer (CSS + the Settings
 * toggle in the top bar).
 */

import { useAppState } from '../app/state/hooks';
import { sanitizeSettings } from '../app/state/defaults';
import type { AppSettings } from '../app/state/types';

const ATLAS_PRESETS = [1024, 2048, 4096, 8192] as const;

export function SettingsPanel() {
  const { state, actions } = useAppState();
  const settings = state.settings;
  const open = state.ui.settingsOpen;

  const patch = (p: Partial<AppSettings>) => actions.updateSettings(p);

  return (
    <aside
      id="settings-panel"
      className={`pane pane-settings${open ? ' is-open' : ''}`}
      aria-label="Packing settings"
    >
      <div className="pane-header">
        <h2>Settings</h2>
        <button
          type="button"
          className="btn btn-small settings-close"
          onClick={actions.toggleSettings}
          aria-label="Close settings"
        >
          ✕
        </button>
      </div>

      <div className="settings-body">
        <fieldset className="settings-group">
          <legend>Layout</legend>
          <label className="field">
            <span>Packing mode</span>
            <select
              value={settings.layoutMode}
              onChange={(e) => patch({ layoutMode: e.target.value as AppSettings['layoutMode'] })}
            >
              <option value="maxrects">MaxRects</option>
              <option value="shelf">Shelf</option>
              <option value="grid">Grid</option>
            </select>
          </label>

          <label className="field">
            <span>Multi-bin</span>
            <input
              type="checkbox"
              checked={settings.multiBin}
              onChange={(e) => patch({ multiBin: e.target.checked })}
            />
          </label>
        </fieldset>

        <fieldset className="settings-group">
          <legend>Atlas size</legend>
          <div className="preset-row" role="group" aria-label="Atlas size presets">
            {ATLAS_PRESETS.map((preset) => {
              const active = settings.maxWidth === preset && settings.maxHeight === preset;
              return (
                <button
                  key={preset}
                  type="button"
                  className={`btn btn-small preset-btn${active ? ' is-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => patch({ maxWidth: preset, maxHeight: preset })}
                >
                  {preset}
                </button>
              );
            })}
          </div>
          <label className="field">
            <span>Max width</span>
            <input
              type="number"
              min={1}
              max={8192}
              step={1}
              value={settings.maxWidth}
              onChange={(e) => patch({ maxWidth: Number(e.target.value) || 1 })}
            />
          </label>
          <label className="field">
            <span>Max height</span>
            <input
              type="number"
              min={1}
              max={8192}
              step={1}
              value={settings.maxHeight}
              onChange={(e) => patch({ maxHeight: Number(e.target.value) || 1 })}
            />
          </label>
        </fieldset>

        <fieldset className="settings-group">
          <legend>Spacing</legend>
          <label className="field">
            <span>Padding (px)</span>
            <input
              type="number"
              min={0}
              max={64}
              step={1}
              value={settings.padding}
              onChange={(e) => patch({ padding: Number(e.target.value) || 0 })}
            />
          </label>
          <label className="field">
            <span>Extrude (px)</span>
            <input
              type="range"
              min={0}
              max={4}
              step={1}
              value={settings.extrude}
              onChange={(e) => patch({ extrude: Number(e.target.value) })}
            />
            <output>{settings.extrude}</output>
          </label>
        </fieldset>

        <fieldset className="settings-group">
          <legend>Trim &amp; scale</legend>
          <label className="field">
            <span>Trim transparent borders</span>
            <input
              type="checkbox"
              checked={settings.trim}
              onChange={(e) => patch({ trim: e.target.checked })}
            />
          </label>
          <label className="field">
            <span>Keep original size</span>
            <input
              type="checkbox"
              checked={settings.keepOriginalSize}
              onChange={(e) => patch({ keepOriginalSize: e.target.checked })}
            />
          </label>
          <label className="field">
            <span>Allow rotation</span>
            <input
              type="checkbox"
              checked={settings.allowRotation}
              onChange={(e) => patch({ allowRotation: e.target.checked })}
            />
          </label>
          <label className="field">
            <span>Scale</span>
            <input
              type="number"
              min={0.25}
              max={4}
              step={0.25}
              value={settings.scale}
              onChange={(e) => {
                const next = sanitizeSettings({ ...settings, scale: Number(e.target.value) });
                patch({ scale: next.scale });
              }}
            />
          </label>
          <label className="field">
            <span>Nearest-neighbour scaling</span>
            <input
              type="checkbox"
              checked={settings.nearestNeighbour}
              onChange={(e) => patch({ nearestNeighbour: e.target.checked })}
            />
          </label>
        </fieldset>

        <fieldset className="settings-group">
          <legend>Output</legend>
          <label className="field">
            <span>Image format</span>
            <select
              value={settings.imageFormat}
              onChange={(e) => patch({ imageFormat: e.target.value as AppSettings['imageFormat'] })}
            >
              <option value="png">PNG</option>
              <option value="webp">WebP</option>
            </select>
          </label>
          {settings.imageFormat === 'webp' && (
            <label className="field">
              <span>WebP quality</span>
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={settings.webpQuality}
                onChange={(e) => patch({ webpQuality: Number(e.target.value) })}
              />
              <output>{settings.webpQuality.toFixed(2)}</output>
            </label>
          )}
          <fieldset className="field-sub">
            <legend>JSON metadata</legend>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={settings.jsonFormats.includes('hash')}
                onChange={(e) =>
                  patch({
                    jsonFormats: e.target.checked
                      ? [...settings.jsonFormats, 'hash' as const]
                      : settings.jsonFormats.filter((f) => f !== 'hash'),
                  })
                }
              />
              <span>Hash</span>
            </label>
            <label className="checkbox-inline">
              <input
                type="checkbox"
                checked={settings.jsonFormats.includes('array')}
                onChange={(e) =>
                  patch({
                    jsonFormats: e.target.checked
                      ? [...settings.jsonFormats, 'array' as const]
                      : settings.jsonFormats.filter((f) => f !== 'array'),
                  })
                }
              />
              <span>Array</span>
            </label>
          </fieldset>
        </fieldset>

        <fieldset className="settings-group">
          <legend>ZIP contents</legend>
          <label className="field">
            <span>Atlas image(s)</span>
            <input
              type="checkbox"
              checked={settings.zipIncludeImages}
              onChange={(e) => patch({ zipIncludeImages: e.target.checked })}
            />
          </label>
          <label className="field">
            <span>README.md</span>
            <input
              type="checkbox"
              checked={settings.includeReadme}
              onChange={(e) => patch({ includeReadme: e.target.checked })}
            />
          </label>
          <p className="field-note">
            JSON metadata follows the Hash/Array selection above — one JSON per
            atlas. Turning an option off drops those files from the ZIP.
          </p>
        </fieldset>
      </div>
    </aside>
  );
}