/**
 * Validation limits per SPEC §4: per-file pixel cap and image-format check.
 * Pure functions — no DOM required.
 */

import { DEFAULT_ALLOWED_EXTENSIONS, type IngestError } from './types';
import { fileExtension } from './naming';

/**
 * Enforce the per-file size cap (default 8192 px per side, SPEC §4).
 * Returns `null` when within cap, otherwise a ready-to-report per-file error.
 */
export function checkSizeCap(
  width: number,
  height: number,
  maxSide: number,
  fileName = '',
): IngestError | null {
  if (width <= maxSide && height <= maxSide) return null;
  return {
    code: 'size-cap-exceeded',
    message: `Image is ${width}×${height} px, exceeding the per-file cap of ${maxSide} px per side`,
    fileName,
  };
}

/** Best-guess MIME type from a file extension (ZIP entries carry no MIME). */
export function guessMimeType(fileName: string): string {
  switch (fileExtension(fileName)) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'bmp':
      return 'image/bmp';
    case 'gif':
      return 'image/gif';
    case 'svg':
      return 'image/svg+xml';
    case 'avif':
      return 'image/avif';
    default:
      return 'application/octet-stream';
  }
}

/**
 * Is this file name / MIME type an accepted image? (SPEC §4 v1 formats.)
 * Accepts by known extension or by an `image/*` MIME type.
 */
export function isAllowedImage(
  fileName: string,
  mimeType: string,
  allowedExtensions: readonly string[] = DEFAULT_ALLOWED_EXTENSIONS,
): boolean {
  if (allowedExtensions.includes(fileExtension(fileName))) return true;
  return mimeType.startsWith('image/');
}