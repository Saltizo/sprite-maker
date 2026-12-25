/**
 * Export public API (SPEC §6): TexturePacker-compatible JSON writers,
 * JSZip bundle assembly with a generated README, and project JSON
 * save/load (settings + file list, names/dimensions only).
 */

export {
  buildJsonArray,
  buildJsonFrame,
  buildJsonHash,
  serializeAtlasJson,
  type AtlasJsonFormat,
  type AtlasJsonMeta,
  type JsonAtlasArrayEntry,
  type JsonAtlasFrame,
  type JsonAtlasHash,
  type JsonFrameSource,
} from './json';
export {
  PROJECT_FORMAT,
  PROJECT_VERSION,
  ProjectJsonError,
  createProjectDocument,
  parseProjectJson,
  stringifyProject,
  type ProjectDocument,
  type ProjectFileEntry,
  type ProjectSettings,
} from './project';
export {
  buildExportZip,
  generateReadme,
  type BuildZipOptions,
  type ReadmeInfo,
  type ZipBundlePart,
} from './zip';