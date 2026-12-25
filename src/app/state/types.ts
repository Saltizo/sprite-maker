/**
 * App state model (SPEC §8.2: React context + `useReducer`, no external
 * store). The state is kept pure-data so the reducer is unit-testable;
 * non-serializable platform handles (`ImageBitmap`, `Blob`) live inside
 * entries/output as opaque values.
 */

import type { DecodedImage } from '../../core/decode-client';
import type { PackAtlasOutput } from '../../core/pack-client';
import type { ProjectSettings } from '../../core/export/project';

/** Per-file status shown as a list badge (SPEC §3 left pane). */
export type SpriteStatus = 'decoding' | 'ok' | 'trimmed' | 'error';

/** One row of the sprite list. `id` is the unique frame name. */
export interface SpriteEntry {
  /** Unique frame name (ingest naming, folder-prefixed). */
  id: string;
  /** Sanitized frame name with folder prefix, e.g. `enemies/slime_0`. */
  name: string;
  /** Original base file name, e.g. `slime.png`. */
  fileName: string;
  /** Path relative to the import root. */
  relativePath: string;
  /** Raw file size in bytes (source size for the row's size readout). */
  sourceBytes: number;
  status: SpriteStatus;
  /** Include/exclude toggle (SPEC §3: excluded sprites are not packed). */
  included: boolean;
  /** Source pixel width (filled once decoded). */
  width?: number;
  /** Source pixel height (filled once decoded). */
  height?: number;
  /** Error message when `status === 'error'` (SPEC §2-J6). */
  errorMessage?: string;
  /** Thumbnail data URL (generated off decoded pixels, cached). */
  thumbnail?: string;
  /** Decoded pixels (kept for live re-packs; excluded from project JSON). */
  decoded?: DecodedImage;
}

/**
 * UI settings. Extends the project JSON schema (`ProjectSettings`) with
 * `trim` — the on/off variant of SPEC §5.3. `trim` is persisted in
 * localStorage but is not part of the canonical project document schema.
 */
export interface AppSettings extends ProjectSettings {
  trim: boolean;
}

/** Pack lifecycle for the center pane (progress bar + stats). */
export type PackStatus = 'idle' | 'packing' | 'done' | 'error';

export interface PackState {
  status: PackStatus;
  /** Latest successful pack output (atlases, placements, warnings). */
  output?: PackAtlasOutput;
  /** Failure message when `status === 'error'`. */
  error?: string;
}

/** Pure UI state (hover cross-highlighting, selection, overlays). */
export interface UiState {
  /** Selected sprite row id (click/keyboard selection). */
  selectedId: string | null;
  /** Hovered sprite id — shared between list rows and canvas (SPEC §3). */
  hoverId: string | null;
  /** Frame outlines + labels overlay toggle (SPEC §3 center pane). */
  overlays: boolean;
  /** Settings drawer open state (used below 900 px width). */
  settingsOpen: boolean;
  /** Status bar message (SPEC §3: last action / warnings / errors). */
  statusMessage: string;
}

/** Metadata about a loaded project document (names/dims only). */
export interface ProjectInfo {
  fileName: string;
  fileCount: number;
}

export interface AppState {
  sprites: SpriteEntry[];
  settings: AppSettings;
  pack: PackState;
  ui: UiState;
  project: ProjectInfo | null;
  /**
   * Bumped on every completed import. Re-importing the *same* file names
   * with new pixels must still retrigger the live pack, so the fingerprint
   * includes this counter (names + settings alone would be unchanged).
   */
  importGeneration: number;
}

export type AppAction =
  | { type: 'settings/patch'; patch: Partial<AppSettings> }
  | { type: 'settings/replace'; settings: AppSettings }
  | { type: 'import/started'; count: number }
  | { type: 'import/completed'; entries: SpriteEntry[]; message: string }
  | { type: 'import/failed'; message: string }
  | { type: 'sprite/toggleInclude'; id: string }
  | { type: 'sprite/setIncluded'; ids: readonly string[]; included: boolean }
  | { type: 'ui/select'; id: string | null }
  | { type: 'ui/hover'; id: string | null }
  | { type: 'ui/toggleOverlays' }
  | { type: 'ui/toggleSettings' }
  | { type: 'ui/status'; message: string }
  | { type: 'pack/started' }
  | { type: 'pack/reset' }
  | { type: 'pack/succeeded'; output: PackAtlasOutput }
  | { type: 'pack/failed'; message: string }
  | { type: 'project/loaded'; info: ProjectInfo; settings: AppSettings };
