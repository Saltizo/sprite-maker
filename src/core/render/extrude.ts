/**
 * Extrude / bleed ring duplication (SPEC §5.5).
 *
 * Pure function over raw RGBA buffers — no canvas, no DOM — so the same
 * code runs in the pack worker, on the main thread, and in unit tests.
 *
 * Algorithm: every pixel of the output buffer takes the colour of its
 * nearest source pixel (edge clamping). The outermost source ring is
 * therefore replicated `amount` pixels outward on all four sides, and the
 * corners receive their nearest edge/corner pixel — the classic sprite
 * "solid-colour bleed" that keeps bilinear/mipmap sampling from pulling
 * neighbouring atlas colours across sprite edges.
 */

/** Pixel size of one RGBA pixel. */
const BYTES_PER_PIXEL = 4;

/**
 * Produce `data` extruded by `amount` pixels: the output has dimensions
 * `(width + 2 * amount) × (height + 2 * amount)` and duplicates the
 * outermost pixel ring into the surrounding margin.
 *
 * `amount` must be an integer in 0–4 (SPEC §5.5); out-of-range values are
 * clamped and non-finite values are treated as 0. Returns the input
 * unchanged (same reference) when no extrusion is requested.
 */
export function extrudeRgba(
  data: Uint8ClampedArray | Uint8Array,
  width: number,
  height: number,
  amount: number,
): Uint8ClampedArray {
  const e = clampAmount(amount);
  if (e === 0 || width === 0 || height === 0) {
    return new Uint8ClampedArray(data);
  }

  const outWidth = width + 2 * e;
  const outHeight = height + 2 * e;
  const out = new Uint8ClampedArray(outWidth * outHeight * BYTES_PER_PIXEL);

  for (let y = 0; y < outHeight; y += 1) {
    // Nearest source row (edge clamp).
    const srcY = Math.min(Math.max(y - e, 0), height - 1);
    const srcRow = srcY * width;
    const dstRow = y * outWidth;
    for (let x = 0; x < outWidth; x += 1) {
      // Nearest source column (edge clamp).
      const srcX = Math.min(Math.max(x - e, 0), width - 1);
      const src = (srcRow + srcX) * BYTES_PER_PIXEL;
      const dst = (dstRow + x) * BYTES_PER_PIXEL;
      out[dst] = data[src];
      out[dst + 1] = data[src + 1];
      out[dst + 2] = data[src + 2];
      out[dst + 3] = data[src + 3];
    }
  }

  return out;
}

/** Clamp an extrude amount to the SPEC §5.5 range (0–4, integer pixels). */
function clampAmount(amount: number): number {
  if (!Number.isFinite(amount)) return 0;
  return Math.min(Math.max(Math.floor(amount), 0), 4);
}