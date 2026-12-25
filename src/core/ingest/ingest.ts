/**
 * Ingest pipeline (SPEC §4): convert File/Blob inputs and ZIP archives into
 * a normalized sprite-source list with SPEC §4 naming rules.
 *
 * - Filename stem = frame name, sanitized, deduped with numeric suffixes.
 * - Subfolder paths become name prefixes (`enemies/slime_0`).
 * - Zero-size and non-image files are per-file errors and never abort the
 *   batch; per-file size caps are enforced at decode time (see limits.ts).
 * - ZIP archives are unpacked with JSZip (MIT grant, SPEC §8.2); nested ZIPs
 *   recurse up to MAX_ZIP_DEPTH, non-image entries are skipped with an error.
 *
 * Framework-free: only `Blob.arrayBuffer()` / `Blob` (web platform, also
 * available in Node ≥ 18) are touched.
 */

import JSZip from 'jszip';
import type {
  FileInput,
  IngestBatch,
  SpriteSource,
  ZipInput,
} from './types';
import { toBlobPart } from './types';
import { NameRegistry, buildFrameName } from './naming';
import { guessMimeType, isAllowedImage } from './limits';

/** Nested-ZIP recursion limit (guard against zip bombs). */
export const MAX_ZIP_DEPTH = 4;

export interface IngestOptions {
  /** Per-file pixel cap per side (default 8192; enforced at decode time). */
  maxSide?: number;
  /** Accepted image extensions (default: SPEC §4 v1 set). */
  allowedExtensions?: readonly string[];
}

/** Read a Blob's bytes into an owned Uint8Array. */
async function readBytes(blob: Blob): Promise<Uint8Array> {
  const buffer = await blob.arrayBuffer();
  return new Uint8Array(buffer);
}

/**
 * Validate + name a list of file inputs. Never throws for individual file
 * failures: zero-size and non-image files land in `errors`, the rest in
 * `sources`. Names are deduped across the whole batch in input order.
 */
export async function normalizeFileInputs(
  inputs: readonly FileInput[],
  options: IngestOptions = {},
  registry: NameRegistry = new NameRegistry(),
): Promise<IngestBatch> {
  const allowedExtensions = options.allowedExtensions;
  const batch: IngestBatch = { sources: [], errors: [] };

  for (const input of inputs) {
    const fileName = input.name;
    const blob = input.blob;

    if (blob.size === 0) {
      batch.errors.push({
        code: 'zero-size',
        message: `File "${fileName}" is zero bytes`,
        fileName,
      });
      continue;
    }

    const mimeType = blob.type || guessMimeType(fileName);
    if (!isAllowedImage(fileName, mimeType, allowedExtensions)) {
      batch.errors.push({
        code: 'non-image',
        message: `File "${fileName}" is not a supported image type (${mimeType})`,
        fileName,
      });
      continue;
    }

    let data: Uint8Array;
    try {
      data = await readBytes(blob);
    } catch {
      batch.errors.push({
        code: 'read-failed',
        message: `File "${fileName}" could not be read`,
        fileName,
      });
      continue;
    }

    const source: SpriteSource = {
      name: registry.allocate(buildFrameName(fileName, input.relativePath)),
      fileName,
      relativePath: input.relativePath ?? fileName,
      mimeType,
      size: data.byteLength,
      data,
    };
    batch.sources.push(source);
  }

  return batch;
}

/** Convenience: ingest a list of real `File` objects (drag-drop / pickers). */
export async function ingestFiles(
  files: readonly File[],
  options: IngestOptions = {},
): Promise<IngestBatch> {
  const inputs: FileInput[] = files.map((file) => ({
    name: file.name,
    relativePath:
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
    blob: file,
  }));
  return normalizeFileInputs(inputs, options);
}

interface ZipWalkState {
  registry: NameRegistry;
  options: IngestOptions;
  batch: IngestBatch;
}

/** Recursively walk ZIP entries, feeding images through the same pipeline. */
async function walkZip(
  zip: JSZip,
  prefix: string,
  depth: number,
  state: ZipWalkState,
): Promise<void> {
  // Sorted for deterministic output order (same archive → same names).
  const paths = Object.keys(zip.files).sort();

  for (const path of paths) {
    const entry = zip.files[path];
    if (entry.dir) continue;

    const baseName = path.slice(path.lastIndexOf('/') + 1);
    const relativePath = `${prefix}${path}`;

    if (/\.zip$/i.test(baseName)) {
      if (depth >= MAX_ZIP_DEPTH) {
        state.batch.errors.push({
          code: 'zip-depth-exceeded',
          message: `Nested ZIP "${relativePath}" exceeds the maximum nesting depth of ${MAX_ZIP_DEPTH}`,
          fileName: baseName,
        });
        continue;
      }
      try {
        const bytes = await entry.async('uint8array');
        const nested = await JSZip.loadAsync(bytes);
        await walkZip(nested, `${prefix}${baseName}/`, depth + 1, state);
      } catch {
        state.batch.errors.push({
          code: 'zip-error',
          message: `Nested ZIP "${relativePath}" could not be unpacked`,
          fileName: baseName,
        });
      }
      continue;
    }

    if (!isAllowedImage(baseName, '', state.options.allowedExtensions)) {
      state.batch.errors.push({
        code: 'non-image',
        message: `ZIP entry "${relativePath}" is not a supported image type`,
        fileName: baseName,
      });
      continue;
    }

    try {
      const bytes = await entry.async('uint8array');
      const input: FileInput = {
        name: baseName,
        relativePath,
        blob: new Blob([toBlobPart(bytes)], { type: guessMimeType(baseName) }),
      };
      const result = await normalizeFileInputs([input], state.options, state.registry);
      state.batch.sources.push(...result.sources);
      state.batch.errors.push(...result.errors);
    } catch {
      state.batch.errors.push({
        code: 'read-failed',
        message: `ZIP entry "${relativePath}" could not be read`,
        fileName: baseName,
      });
    }
  }
}

/**
 * Unpack a ZIP archive and ingest its image files through the same naming /
 * dedupe pipeline. Non-image entries are skipped with per-file errors.
 */
export async function ingestZip(
  data: ZipInput,
  options: IngestOptions = {},
): Promise<IngestBatch> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    // Nothing usable can be named here; report against the archive itself.
    return {
      sources: [],
      errors: [
        {
          code: 'zip-error',
          message: 'The uploaded file is not a valid ZIP archive',
          fileName: '(zip)',
        },
      ],
    };
  }

  const state: ZipWalkState = {
    registry: new NameRegistry(),
    options,
    batch: { sources: [], errors: [] },
  };
  await walkZip(zip, '', 0, state);
  return state.batch;
}