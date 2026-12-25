/**
 * Trim algorithm (SPEC §5.3): detect and remove fully transparent
 * (alpha = 0) border pixels.
 *
 * Pure functions over raw RGBA buffers — no DOM required, so the same code
 * runs in workers, on the main thread, and in unit tests.
 *
 * Field semantics follow TexturePacker's documented format (SPEC §6.2):
 * - `sourceSize`            = original sprite dimensions
 * - `spriteSourceSize`      = trim offset + trimmed size within the source
 * - `trimmed`               = whether any border was removed
 */

/** Pixel size of one RGBA pixel in the input buffer. */
const BYTES_PER_PIXEL = 4;

/** Alpha index within one RGBA pixel. */
const ALPHA_INDEX = 3;

/** Raw RGBA buffer + dimensions — the shape workers/main thread exchange. */
export interface RgbaImage {
  data: Uint8ClampedArray | Uint8Array;
  width: number;
  height: number;
}

/** The trimmed rectangle within the source image (TexturePacker `frame`-like). */
export interface TrimRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Trim metadata for one sprite. `rect` is the trimmed region inside the
 * original image; when `trimmed` is false, `rect` spans the full image
 * (or is empty for a fully transparent image — there is nothing to keep).
 */
export interface TrimInfo {
  rect: TrimRect;
  trimmed: boolean;
  sourceWidth: number;
  sourceHeight: number;
}

/** Result of pixel trimming: possibly-cropped (or re-centred) pixel data. */
export interface TrimmedPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
  info: TrimInfo;
  /** Whether `data` was re-centred at original dimensions. */
  keepOriginalSize: boolean;
}

export interface TrimOptions {
  /**
   * "Keep original size" variant (SPEC §5.3): output keeps the original
   * dimensions with the trimmed pixels centred, for engines/pipelines that
   * expect untrimmed source sizes.
   */
  keepOriginalSize?: boolean;
}

/** Read the alpha byte of pixel (x, y) from an RGBA buffer. */
function alphaAt(data: Uint8ClampedArray | Uint8Array, width: number, x: number, y: number): number {
  return data[(y * width + x) * BYTES_PER_PIXEL + ALPHA_INDEX];
}

/** Is every pixel of row `y` fully transparent (alpha = 0)? */
function rowFullyTransparent(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  y: number,
): boolean {
  for (let x = 0; x < width; x += 1) {
    if (alphaAt(data, width, x, y) !== 0) return false;
  }
  return true;
}

/** Is every pixel of column `x` fully transparent (alpha = 0)? */
function columnFullyTransparent(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  x: number,
): boolean {
  for (let y = 0; y < height; y += 1) {
    if (alphaAt(data, width, x, y) !== 0) return false;
  }
  return true;
}

/**
 * Compute the trim rectangle: scan border rows/columns for fully transparent
 * pixels (alpha = 0) and return the smallest rect containing all non-empty
 * pixels. A fully transparent image yields an empty rect with `trimmed`
 * false (nothing meaningful to keep).
 */
export function computeTrim(image: RgbaImage): TrimInfo {
  const { data, width, height } = image;
  const info: TrimInfo = {
    rect: { x: 0, y: 0, w: 0, h: 0 },
    trimmed: false,
    sourceWidth: width,
    sourceHeight: height,
  };
  if (width === 0 || height === 0) return info;

  let top = 0;
  while (top < height && rowFullyTransparent(data, width, top)) top += 1;
  let bottom = height - 1;
  while (bottom >= top && rowFullyTransparent(data, width, bottom)) bottom -= 1;
  let left = 0;
  while (left < width && columnFullyTransparent(data, width, height, left)) left += 1;
  let right = width - 1;
  while (right >= left && columnFullyTransparent(data, width, height, right)) right -= 1;

  if (top > bottom || left > right) {
    // Fully transparent: empty rect, no trim recorded.
    return info;
  }

  info.rect = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 };
  info.trimmed =
    info.rect.w < width || info.rect.h < height;
  return info;
}

/**
 * Produce the pixel payload for one sprite, honouring the optional
 * keep-original-size variant:
 * - default: cropped to the trimmed rect
 * - `keepOriginalSize`: original dimensions, trimmed pixels centred,
 *   cleared pixels left fully transparent (alpha = 0)
 * - untrimmed (and fully transparent) images pass through unchanged
 */
export function trimToPixels(image: RgbaImage, options: TrimOptions = {}): TrimmedPixels {
  const { data, width, height } = image;
  const keepOriginalSize = options.keepOriginalSize ?? false;
  const info = computeTrim(image);
  const passthrough: TrimmedPixels = {
    data: new Uint8ClampedArray(data),
    width,
    height,
    info,
    keepOriginalSize: false,
  };

  if (!info.trimmed || info.rect.w === 0 || info.rect.h === 0) return passthrough;

  const { x, y, w, h } = info.rect;

  if (!keepOriginalSize) {
    const cropped = new Uint8ClampedArray(w * h * BYTES_PER_PIXEL);
    for (let row = 0; row < h; row += 1) {
      const srcStart = ((y + row) * width + x) * BYTES_PER_PIXEL;
      cropped.set(data.subarray(srcStart, srcStart + w * BYTES_PER_PIXEL), row * w * BYTES_PER_PIXEL);
    }
    return { data: cropped, width: w, height: h, info, keepOriginalSize: false };
  }

  // Keep-original-size: centre the trimmed region in the original dimensions.
  const out = new Uint8ClampedArray(width * height * BYTES_PER_PIXEL);
  const dx = Math.floor((width - w) / 2);
  const dy = Math.floor((height - h) / 2);
  for (let row = 0; row < h; row += 1) {
    const srcStart = ((y + row) * width + x) * BYTES_PER_PIXEL;
    const dstStart = ((dy + row) * width + dx) * BYTES_PER_PIXEL;
    out.set(data.subarray(srcStart, srcStart + w * BYTES_PER_PIXEL), dstStart);
  }
  return { data: out, width, height, info, keepOriginalSize: true };
}