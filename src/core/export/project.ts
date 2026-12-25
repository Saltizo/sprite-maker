/**
 * Project JSON persistence (SPEC §6.4): save/load the full settings plus
 * the file list — names and dimensions only, never pixels — so a session
 * is portable (also used for localStorage autosave by WP5). No server
 * storage (privacy, SPEC §8.1).
 *
 * Loading is strict: unknown pixel-like fields are rejected instead of
 * being silently carried through, which keeps a "names/dims only" promise
 * auditable and prevents accidentally huge documents from leaking in.
 */

import type { PackLayoutMode } from '../pack';
import type { AtlasJsonFormat } from './json';
import type { RenderImageFormat } from '../render/types';

/** Document discriminator + schema version. */
export const PROJECT_FORMAT = 'sprite-maker-project';
export const PROJECT_VERSION = 1;

/** One imported file as recorded in a project (metadata only — no pixels). */
export interface ProjectFileEntry {
  /** Sanitized frame name (ingest naming, e.g. `enemies/slime_0`). */
  name: string;
  /** Original base file name (e.g. `slime.png`). */
  fileName: string;
  /** Source image width in pixels. */
  width: number;
  /** Source image height in pixels. */
  height: number;
}

/** Full user-facing settings captured by a project document. */
export interface ProjectSettings {
  // Packing (SPEC §5).
  layoutMode: PackLayoutMode;
  maxWidth: number;
  maxHeight: number;
  padding: number;
  extrude: number;
  allowRotation: boolean;
  scale: number;
  nearestNeighbour: boolean;
  multiBin: boolean;
  // Trim (SPEC §5.3).
  keepOriginalSize: boolean;
  // Export (SPEC §6).
  jsonFormats: AtlasJsonFormat[];
  imageFormat: RenderImageFormat;
  webpQuality: number;
}

/** A saved sprite-maker project (SPEC §6.4). */
export interface ProjectDocument {
  format: typeof PROJECT_FORMAT;
  version: typeof PROJECT_VERSION;
  settings: ProjectSettings;
  files: ProjectFileEntry[];
}

/** Error thrown when a project document fails validation (load path). */
export class ProjectJsonError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(`Invalid project JSON: ${message} (at "${path}")`);
    this.name = 'ProjectJsonError';
    this.path = path;
  }
}

/**
 * Key patterns that must never appear in a project document: any hint of
 * embedded pixel data (SPEC §6.4: "names only, not pixels"). Matching is
 * case-insensitive over the whole document tree (object keys only).
 */
const PIXEL_LIKE_KEY_PATTERNS: readonly RegExp[] = [
  /pixel/i,
  /rgba/i,
  /imagedata/i,
  /bitmap/i,
  /base64/i,
  /^data$/i,
  /^buffer$/i,
  /^blob$/i,
  /^img$/i,
  /^image$/i,
  /^bytes$/i,
];

function isPixelLikeKey(key: string): boolean {
  return PIXEL_LIKE_KEY_PATTERNS.some((pattern) => pattern.test(key));
}

/** Recursively reject any pixel-like key in parsed JSON. */
function assertNoPixelData(value: unknown, path: string): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertNoPixelData(item, `${path}[${index}]`));
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isPixelLikeKey(key)) {
        throw new ProjectJsonError(path, `"${key}" looks like pixel data; projects store names/dimensions only`);
      }
      assertNoPixelData(item, `${path}.${key}`);
    }
  }
}

function requireObject(value: unknown, path: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProjectJsonError(path, 'expected an object');
  }
  return value as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, key: string, path: string): string {
  const value = record[key];
  if (typeof value !== 'string') {
    throw new ProjectJsonError(`${path}.${key}`, 'expected a string');
  }
  return value;
}

function requireBoolean(record: Record<string, unknown>, key: string, path: string): boolean {
  const value = record[key];
  if (typeof value !== 'boolean') {
    throw new ProjectJsonError(`${path}.${key}`, 'expected a boolean');
  }
  return value;
}

function requireNumber(
  record: Record<string, unknown>,
  key: string,
  path: string,
  min?: number,
  max?: number,
): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new ProjectJsonError(`${path}.${key}`, 'expected a finite number');
  }
  if (min !== undefined && value < min) {
    throw new ProjectJsonError(`${path}.${key}`, `expected >= ${min}, got ${value}`);
  }
  if (max !== undefined && value > max) {
    throw new ProjectJsonError(`${path}.${key}`, `expected <= ${max}, got ${value}`);
  }
  return value;
}

const LAYOUT_MODES: readonly PackLayoutMode[] = ['grid', 'shelf', 'maxrects'];

function parseSettings(value: unknown): ProjectSettings {
  const record = requireObject(value, 'settings');
  const layoutMode = requireString(record, 'layoutMode', 'settings');
  if (!LAYOUT_MODES.includes(layoutMode as PackLayoutMode)) {
    throw new ProjectJsonError('settings.layoutMode', `unknown layout mode "${layoutMode}"`);
  }
  const jsonFormatsRaw = record['jsonFormats'];
  if (!Array.isArray(jsonFormatsRaw) || jsonFormatsRaw.length === 0) {
    throw new ProjectJsonError('settings.jsonFormats', 'expected a non-empty array');
  }
  const jsonFormats: AtlasJsonFormat[] = jsonFormatsRaw.map((format, index) => {
    if (format !== 'hash' && format !== 'array') {
      throw new ProjectJsonError(`settings.jsonFormats[${index}]`, 'expected "hash" or "array"');
    }
    return format;
  });
  const imageFormatRaw = requireString(record, 'imageFormat', 'settings');
  if (imageFormatRaw !== 'png' && imageFormatRaw !== 'webp') {
    throw new ProjectJsonError('settings.imageFormat', 'expected "png" or "webp"');
  }

  return {
    layoutMode: layoutMode as PackLayoutMode,
    maxWidth: requireNumber(record, 'maxWidth', 'settings', 1),
    maxHeight: requireNumber(record, 'maxHeight', 'settings', 1),
    padding: requireNumber(record, 'padding', 'settings', 0),
    extrude: requireNumber(record, 'extrude', 'settings', 0, 4),
    allowRotation: requireBoolean(record, 'allowRotation', 'settings'),
    scale: requireNumber(record, 'scale', 'settings', 0.25, 4),
    nearestNeighbour: requireBoolean(record, 'nearestNeighbour', 'settings'),
    multiBin: requireBoolean(record, 'multiBin', 'settings'),
    keepOriginalSize: requireBoolean(record, 'keepOriginalSize', 'settings'),
    jsonFormats,
    imageFormat: imageFormatRaw as RenderImageFormat,
    webpQuality: requireNumber(record, 'webpQuality', 'settings', 0, 1),
  };
}

function parseFileEntry(value: unknown, path: string): ProjectFileEntry {
  const record = requireObject(value, path);
  return {
    name: requireString(record, 'name', path),
    fileName: requireString(record, 'fileName', path),
    width: requireNumber(record, 'width', path, 1),
    height: requireNumber(record, 'height', path, 1),
  };
}

/**
 * Parse + validate a project JSON string (load path). Throws
 * `ProjectJsonError` on any structural problem, including pixel-like
 * fields anywhere in the document.
 */
export function parseProjectJson(text: string): ProjectDocument {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new ProjectJsonError('(root)', err instanceof Error ? err.message : 'unparseable JSON');
  }

  // Reject pixel-like keys before anything else — even in unexpected spots.
  assertNoPixelData(parsed, '(root)');

  const record = requireObject(parsed, '(root)');
  const format = requireString(record, 'format', '(root)');
  if (format !== PROJECT_FORMAT) {
    throw new ProjectJsonError('(root).format', `expected "${PROJECT_FORMAT}", got "${format}"`);
  }
  const version = requireNumber(record, 'version', '(root)');
  if (version !== PROJECT_VERSION) {
    throw new ProjectJsonError('(root).version', `unsupported version ${version} (expected ${PROJECT_VERSION})`);
  }

  const filesRaw = record['files'];
  if (!Array.isArray(filesRaw)) {
    throw new ProjectJsonError('(root).files', 'expected an array');
  }

  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    settings: parseSettings(record['settings']),
    files: filesRaw.map((entry, index) => parseFileEntry(entry, `(root).files[${index}]`)),
  };
}

/**
 * Serialize a project document deterministically (stable key order,
 * 2-space indent). Round-trips through `parseProjectJson` unchanged.
 */
export function stringifyProject(doc: ProjectDocument): string {
  return JSON.stringify(
    {
      format: doc.format,
      version: doc.version,
      settings: {
        layoutMode: doc.settings.layoutMode,
        maxWidth: doc.settings.maxWidth,
        maxHeight: doc.settings.maxHeight,
        padding: doc.settings.padding,
        extrude: doc.settings.extrude,
        allowRotation: doc.settings.allowRotation,
        scale: doc.settings.scale,
        nearestNeighbour: doc.settings.nearestNeighbour,
        multiBin: doc.settings.multiBin,
        keepOriginalSize: doc.settings.keepOriginalSize,
        jsonFormats: [...doc.settings.jsonFormats],
        imageFormat: doc.settings.imageFormat,
        webpQuality: doc.settings.webpQuality,
      },
      files: doc.files.map((file) => ({
        name: file.name,
        fileName: file.fileName,
        width: file.width,
        height: file.height,
      })),
    },
    null,
    2,
  );
}

/** Convenience: build a valid project document from parts. */
export function createProjectDocument(
  settings: ProjectSettings,
  files: readonly ProjectFileEntry[],
): ProjectDocument {
  return {
    format: PROJECT_FORMAT,
    version: PROJECT_VERSION,
    settings: { ...settings, jsonFormats: [...settings.jsonFormats] },
    files: files.map((file) => ({ ...file })),
  };
}