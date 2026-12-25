/**
 * Trim algorithm tests (SPEC §5.3) on synthetic RGBA buffers — pure core
 * functions, no browser APIs required.
 */

import { describe, expect, it } from 'vitest';
import { computeTrim, trimToPixels, type RgbaImage } from '../../src/core/trim';

/** Build an RGBA image from per-pixel alpha values (opaque white RGB). */
function rgba(width: number, height: number, alphaAt: (x: number, y: number) => number): RgbaImage {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      data[i] = 255;
      data[i + 1] = 128;
      data[i + 2] = 64;
      data[i + 3] = alphaAt(x, y);
    }
  }
  return { data, width, height };
}

function pixelAlpha(img: { data: Uint8ClampedArray }, width: number, x: number, y: number): number {
  return img.data[(y * width + x) * 4 + 3];
}

describe('computeTrim', () => {
  it('removes fully transparent border rows and columns', () => {
    // 6×5 image, opaque 2×3 block at (2,1).
    const img = rgba(6, 5, (x, y) => (x >= 2 && x <= 3 && y >= 1 && y <= 3 ? 255 : 0));
    const info = computeTrim(img);
    expect(info.trimmed).toBe(true);
    expect(info.rect).toEqual({ x: 2, y: 1, w: 2, h: 3 });
    expect(info.sourceWidth).toBe(6);
    expect(info.sourceHeight).toBe(5);
  });

  it('reports no trim for a fully opaque image', () => {
    const img = rgba(4, 4, () => 255);
    const info = computeTrim(img);
    expect(info.trimmed).toBe(false);
    expect(info.rect).toEqual({ x: 0, y: 0, w: 4, h: 4 });
  });

  it('handles a fully transparent image (all alpha = 0)', () => {
    const img = rgba(4, 4, () => 0);
    const info = computeTrim(img);
    expect(info.trimmed).toBe(false);
    // Nothing meaningful to keep: empty rect.
    expect(info.rect).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('treats alpha = 1 as content (only alpha = 0 is transparent)', () => {
    // Single alpha-1 pixel amid opaque pixels: no border is fully transparent.
    const img = rgba(3, 3, (x, y) => (x === 1 && y === 1 ? 1 : 255));
    const info = computeTrim(img);
    expect(info.trimmed).toBe(false);
    expect(info.rect).toEqual({ x: 0, y: 0, w: 3, h: 3 });
  });

  it('keeps a lone alpha-1 pixel as content when trimming', () => {
    // Everything transparent except one alpha-1 pixel at (1,1).
    const img = rgba(3, 3, (x, y) => (x === 1 && y === 1 ? 1 : 0));
    const info = computeTrim(img);
    expect(info.trimmed).toBe(true);
    expect(info.rect).toEqual({ x: 1, y: 1, w: 1, h: 1 });
  });

  it('handles 1×1 images', () => {
    const opaque = computeTrim(rgba(1, 1, () => 255));
    expect(opaque.trimmed).toBe(false);
    expect(opaque.rect).toEqual({ x: 0, y: 0, w: 1, h: 1 });

    const transparent = computeTrim(rgba(1, 1, () => 0));
    expect(transparent.trimmed).toBe(false);
    expect(transparent.rect).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('handles uniform images (single colour, partial transparency)', () => {
    // Uniform colour everywhere with alpha 255: no trim.
    const uniform = computeTrim(rgba(5, 5, () => 255));
    expect(uniform.trimmed).toBe(false);

    // Uniform alpha-0 image: fully transparent edge case.
    const blank = computeTrim(rgba(5, 5, () => 0));
    expect(blank.trimmed).toBe(false);
    expect(blank.rect.w).toBe(0);
  });

  it('trims only from edges that are fully transparent', () => {
    // Row 0 fully transparent; rows 1-3 fully opaque (including column 0),
    // so only the top edge trims.
    const img = rgba(4, 4, (_x, y) => (y >= 1 ? 255 : 0));
    const info = computeTrim(img);
    expect(info.rect).toEqual({ x: 0, y: 1, w: 4, h: 3 });
    expect(info.trimmed).toBe(true);
  });

  it('handles zero dimensions gracefully', () => {
    const info = computeTrim({ data: new Uint8ClampedArray(0), width: 0, height: 0 });
    expect(info.trimmed).toBe(false);
    expect(info.rect).toEqual({ x: 0, y: 0, w: 0, h: 0 });
  });

  it('is deterministic for identical input', () => {
    const img = rgba(7, 3, (x, y) => (x > 1 && x < 5 && y > 0 ? 255 : 0));
    const a = computeTrim(img);
    const b = computeTrim(rgba(7, 3, (x, y) => (x > 1 && x < 5 && y > 0 ? 255 : 0)));
    expect(a).toEqual(b);
  });
});

describe('trimToPixels', () => {
  it('crops to the trimmed rectangle by default', () => {
    const img = rgba(6, 5, (x, y) => (x >= 2 && x <= 3 && y >= 1 && y <= 3 ? 255 : 0));
    const out = trimToPixels(img);
    expect(out.width).toBe(2);
    expect(out.height).toBe(3);
    expect(out.keepOriginalSize).toBe(false);
    // Every output pixel is the opaque content pixel.
    for (let i = 3; i < out.data.length; i += 4) {
      expect(out.data[i]).toBe(255);
    }
    // RGB preserved.
    expect(out.data[0]).toBe(255);
    expect(out.data[1]).toBe(128);
    expect(out.data[2]).toBe(64);
  });

  it('passes untrimmed images through unchanged', () => {
    const img = rgba(4, 4, () => 255);
    const out = trimToPixels(img);
    expect(out.width).toBe(4);
    expect(out.height).toBe(4);
    expect(Array.from(out.data)).toEqual(Array.from(img.data));
  });

  it('passes fully transparent images through unchanged (nothing to keep)', () => {
    const img = rgba(3, 3, () => 0);
    const out = trimToPixels(img);
    expect(out.width).toBe(3);
    expect(out.height).toBe(3);
    expect(out.info.trimmed).toBe(false);
  });

  it('keep-original-size centres the trimmed pixels at original dimensions', () => {
    // 5×4 source, opaque 2×2 block at top-left (0,0).
    const img = rgba(5, 4, (x, y) => (x < 2 && y < 2 ? 255 : 0));
    const out = trimToPixels(img, { keepOriginalSize: true });

    expect(out.keepOriginalSize).toBe(true);
    expect(out.width).toBe(5);
    expect(out.height).toBe(4);
    // Centred offset: floor((5-2)/2)=1, floor((4-2)/2)=1.
    expect(pixelAlpha(out, 5, 1, 1)).toBe(255);
    expect(pixelAlpha(out, 5, 2, 2)).toBe(255);
    // Border around the centred block is fully transparent.
    expect(pixelAlpha(out, 5, 0, 0)).toBe(0);
    expect(pixelAlpha(out, 5, 4, 3)).toBe(0);
    // Trim info still describes the rect within the ORIGINAL source.
    expect(out.info.rect).toEqual({ x: 0, y: 0, w: 2, h: 2 });
    expect(out.info.sourceWidth).toBe(5);
    expect(out.info.sourceHeight).toBe(4);
  });

  it('keep-original-size produces spriteSourceSize-compatible metadata', () => {
    // SPEC §6.2 mapping: sourceSize = original, spriteSourceSize = {x,y,w,h}
    // of the trimmed region within the source.
    const img = rgba(8, 8, (x, y) => (x >= 3 && x <= 4 && y >= 2 && y <= 5 ? 255 : 0));
    const out = trimToPixels(img);
    const spriteSourceSize = {
      x: out.info.rect.x,
      y: out.info.rect.y,
      w: out.info.rect.w,
      h: out.info.rect.h,
    };
    const sourceSize = { w: out.info.sourceWidth, h: out.info.sourceHeight };
    expect(spriteSourceSize).toEqual({ x: 3, y: 2, w: 2, h: 4 });
    expect(sourceSize).toEqual({ w: 8, h: 8 });
    expect(out.info.trimmed).toBe(true);
  });

  it('accepts plain Uint8Array buffers (worker transfer shape)', () => {
    const img = rgba(4, 4, (x, y) => (x >= 1 && x <= 2 && y >= 1 && y <= 2 ? 255 : 0));
    const asUint8 = new Uint8Array(img.data);
    const out = trimToPixels({ data: asUint8, width: 4, height: 4 });
    expect(out.width).toBe(2);
    expect(out.height).toBe(2);
  });
});