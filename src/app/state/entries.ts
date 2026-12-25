/**
 * Pure entry construction from ingest/decode results (SPEC §2-J6: per-file
 * errors are isolated and surfaced as badges; a batch never aborts).
 *
 * Kept out of the reducer so it can be unit-tested without React.
 */

import type { DecodedImage } from '../../core/decode-client';
import type { IngestError, SpriteSource } from '../../core/ingest/types';
import type { SpriteEntry } from './types';

export interface BuildEntriesInput {
  sources: readonly SpriteSource[];
  decoded: readonly DecodedImage[];
  errors: readonly IngestError[];
  /** Thumbnail data URLs keyed by frame name (best-effort). */
  thumbnails: ReadonlyMap<string, string>;
}

/**
 * Build the sprite-list entries for one import batch:
 * - every ingest source becomes an entry (ok once decoded, error otherwise);
 * - ingest/decode errors that never produced a source become error entries;
 * - statuses: `ok` / `trimmed` (set at pack time) / `error`.
 */
export function buildSpriteEntries(input: BuildEntriesInput): SpriteEntry[] {
  const { sources, decoded, errors, thumbnails } = input;

  const decodedByName = new Map<string, DecodedImage>();
  for (const image of decoded) decodedByName.set(image.name, image);

  // Decode errors carry the base file name; map them to sources by name
  // when available, otherwise match the first still-undecoded source with
  // the same file name.
  const errorsByFileName = new Map<string, IngestError[]>();
  for (const error of errors) {
    const list = errorsByFileName.get(error.fileName) ?? [];
    list.push(error);
    errorsByFileName.set(error.fileName, list);
  }

  const consumedErrorKeys = new Set<string>();

  const entries: SpriteEntry[] = sources.map((source) => {
    const image = decodedByName.get(source.name);
    if (image) {
      return {
        id: source.name,
        name: source.name,
        fileName: source.fileName,
        relativePath: source.relativePath,
        sourceBytes: source.size,
        status: 'ok',
        included: true,
        width: image.width,
        height: image.height,
        thumbnail: thumbnails.get(source.name),
        decoded: image,
      };
    }

    const error = findError(errorsByFileName, source.fileName, consumedErrorKeys);
    return {
      id: source.name,
      name: source.name,
      fileName: source.fileName,
      relativePath: source.relativePath,
      sourceBytes: source.size,
      status: 'error',
      included: false,
      errorMessage: error?.message ?? `Could not decode "${source.fileName}"`,
    };
  });

  // Errors with no matching source row (zero-size, non-image, ZIP problems,
  // decode failures already consumed above): show them as standalone error
  // rows so nothing is silently dropped (SPEC §2-J6).
  let extra = 0;
  for (const error of errors) {
    if (consumedErrorKeys.has(errorKey(error))) continue;
    if (error.name && decodedByName.has(error.name)) continue;
    extra += 1;
    entries.push({
      id: `error:${error.fileName}:${extra}`,
      name: error.name ?? error.fileName,
      fileName: error.fileName,
      relativePath: error.fileName,
      sourceBytes: 0,
      status: 'error',
      included: false,
      errorMessage: error.message,
    });
  }

  return entries;
}

function errorKey(error: IngestError): string {
  return `${error.code}:${error.fileName}:${error.message}`;
}

/** Find an unmatched decode error for a source file name (by file name). */
function findError(
  errorsByFileName: ReadonlyMap<string, IngestError[]>,
  fileName: string,
  consumed: Set<string>,
): IngestError | undefined {
  const list = errorsByFileName.get(fileName);
  if (!list) return undefined;
  for (const error of list) {
    const key = errorKey(error);
    if (!consumed.has(key)) {
      consumed.add(key);
      return error;
    }
  }
  return undefined;
}
