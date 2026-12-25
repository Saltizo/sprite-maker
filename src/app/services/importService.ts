/**
 * Import service: acquisition → ingest → decode → thumbnails (SPEC §4).
 *
 * Heavy dependencies (ingest + JSZip, decode client) are dynamically
 * imported so the initial app bundle stays lean (SPEC §7.6 budget); this
 * module is loaded on the first user import only.
 */

import type { IngestError, IngestBatch, SpriteSource } from '../../core/ingest/types';
import type { DecodedImage } from '../../core/decode-client';
import type { FileInput } from '../../core/ingest/types';

export interface ImportResult {
  sources: SpriteSource[];
  decoded: DecodedImage[];
  errors: IngestError[];
  /** Thumbnail data URLs keyed by frame name (best-effort). */
  thumbnails: Map<string, string>;
}

const ZIP_EXTENSION = /\.zip$/i;

/**
 * Ingest + decode a batch of file inputs (images routed through the normal
 * pipeline, ZIP archives unpacked recursively). Per-file errors are
 * collected, never thrown (SPEC §2-J6).
 */
export async function importFileInputs(inputs: readonly FileInput[]): Promise<ImportResult> {
  const { normalizeFileInputs, ingestZip } = await import('../../core/ingest/ingest');
  const { decodeBatch } = await import('../../core/decode-client');

  const zipInputs = inputs.filter((input) => ZIP_EXTENSION.test(input.name));
  const imageInputs = inputs.filter((input) => !ZIP_EXTENSION.test(input.name));

  const batch: IngestBatch = { sources: [], errors: [] };

  if (imageInputs.length > 0) {
    const result = await normalizeFileInputs(imageInputs);
    batch.sources.push(...result.sources);
    batch.errors.push(...result.errors);
  }

  for (const zipInput of zipInputs) {
    try {
      const bytes = new Uint8Array(await zipInput.blob.arrayBuffer());
      const result = await ingestZip(bytes);
      batch.sources.push(...result.sources);
      batch.errors.push(...result.errors);
    } catch (err) {
      batch.errors.push({
        code: 'read-failed',
        message: `ZIP "${zipInput.name}" could not be read${err instanceof Error ? `: ${err.message}` : ''}`,
        fileName: zipInput.name,
      });
    }
  }

  let decoded: DecodedImage[] = [];
  let decodeErrors: IngestError[] = [];
  if (batch.sources.length > 0) {
    const result = await decodeBatch(batch.sources);
    decoded = result.decoded;
    decodeErrors = result.errors;
  }

  const thumbnails = new Map<string, string>();
  for (const image of decoded) {
    const thumbnail = await makeThumbnail(image.pixels, image.width, image.height);
    if (thumbnail) thumbnails.set(image.name, thumbnail);
  }

  return {
    sources: batch.sources,
    decoded,
    errors: [...batch.errors, ...decodeErrors],
    thumbnails,
  };
}

const THUMBNAIL_SIZE = 56;

/**
 * Render a contained thumbnail data URL from decoded pixels (SPEC §3 list
 * thumbnails). Best-effort: returns `''` when no 2D context is available.
 */
export async function makeThumbnail(
  pixels: CanvasImageSource,
  width: number,
  height: number,
): Promise<string> {
  if (width <= 0 || height <= 0) return '';
  const canvas = document.createElement('canvas');
  canvas.width = THUMBNAIL_SIZE;
  canvas.height = THUMBNAIL_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const scale = Math.min(THUMBNAIL_SIZE / width, THUMBNAIL_SIZE / height);
  const drawWidth = width * scale;
  const drawHeight = height * scale;
  ctx.drawImage(
    pixels,
    0,
    0,
    width,
    height,
    (THUMBNAIL_SIZE - drawWidth) / 2,
    (THUMBNAIL_SIZE - drawHeight) / 2,
    drawWidth,
    drawHeight,
  );

  try {
    return canvas.toDataURL('image/png');
  } catch {
    return '';
  }
}
