/**
 * Project JSON persistence (SPEC §6.4): save the full settings + file list
 * (names/dimensions only, never pixels) and load it back. The project
 * module is dependency-light (no JSZip), so it is imported statically.
 */

import {
  createProjectDocument,
  parseProjectJson,
  stringifyProject,
  type ProjectDocument,
  type ProjectFileEntry,
  type ProjectSettings,
} from '../../core/export/project';
import type { AppSettings, SpriteEntry } from '../state/types';

export { parseProjectJson };
export type { ProjectDocument };

/** Strip the UI-only `trim` field (not part of the project schema). */
function toProjectSettings(settings: AppSettings): ProjectSettings {
  return {
    layoutMode: settings.layoutMode,
    maxWidth: settings.maxWidth,
    maxHeight: settings.maxHeight,
    padding: settings.padding,
    extrude: settings.extrude,
    allowRotation: settings.allowRotation,
    scale: settings.scale,
    nearestNeighbour: settings.nearestNeighbour,
    multiBin: settings.multiBin,
    keepOriginalSize: settings.keepOriginalSize,
    jsonFormats: [...settings.jsonFormats],
    imageFormat: settings.imageFormat,
    webpQuality: settings.webpQuality,
  };
}

/** File entries for the project document: decoded sprites only, no pixels. */
export function projectFileEntries(entries: readonly SpriteEntry[]): ProjectFileEntry[] {
  return entries
    .filter((entry) => entry.decoded !== undefined && entry.width && entry.height)
    .map((entry) => ({
      name: entry.name,
      fileName: entry.fileName,
      width: entry.width ?? 1,
      height: entry.height ?? 1,
    }));
}

/** Build the project document for save (SPEC §6.4: settings + names only). */
export function buildProjectDocument(
  settings: AppSettings,
  entries: readonly SpriteEntry[],
): ProjectDocument {
  return createProjectDocument(toProjectSettings(settings), projectFileEntries(entries));
}

/** Serialize a project document for download. */
export function serializeProject(doc: ProjectDocument): string {
  return stringifyProject(doc);
}
