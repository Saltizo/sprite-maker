/**
 * Software-canvas test double (unit tests only).
 *
 * Implements the `RenderDeps` seam with a pure-JS RGBA backing store so
 * compositing can be verified — and golden-filed — without a real browser
 * canvas (jsdom has no 2D context). Supports exactly what the compositor
 * uses: identity/90°-multiple transforms, nearest-neighbour drawImage
 * (integer scales are exact), clearRect, putImageData, getImageData.
 */

import type {
  RenderCanvas,
  RenderContext2D,
  RenderDeps,
  RenderImageData,
  RenderImageFormat,
} from '../../src/core/render/types';

/** Canvas transform state: translation + whole 90° CW rotations. */
interface Transform {
  tx: number;
  ty: number;
  /** Number of 90° clockwise rotations applied (mod 4). */
  rot: number;
}

/** Map a local point through the transform to device (canvas) space. */
function applyPoint(t: Transform, x: number, y: number): [number, number] {
  switch (((t.rot % 4) + 4) % 4) {
    case 0:
      return [x + t.tx, y + t.ty];
    case 1:
      return [-y + t.tx, x + t.ty];
    case 2:
      return [-x + t.tx, -y + t.ty];
    default:
      return [y + t.tx, -x + t.ty];
  }
}

/** One recorded drawing operation (order assertions in tests). */
export interface FakeDrawOp {
  op: 'drawImage' | 'clearRect' | 'putImageData';
  /** Destination device-space top-left (post-transform). */
  dx: number;
  dy: number;
  /** Destination size in device pixels (post-transform footprint). */
  dw: number;
  dh: number;
  /** Source canvas size, for drawImage/putImageData. */
  sw?: number;
  sh?: number;
}

/** 2D context over a raw RGBA buffer. */
export class FakeContext2D implements RenderContext2D {
  imageSmoothingEnabled = true;

  readonly ops: FakeDrawOp[] = [];

  #transform: Transform = { tx: 0, ty: 0, rot: 0 };
  #stack: Transform[] = [];

  constructor(private readonly canvas: FakeCanvas) {}

  save(): void {
    this.#stack.push({ ...this.#transform });
  }

  restore(): void {
    const popped = this.#stack.pop();
    if (popped) this.#transform = popped;
  }

  translate(x: number, y: number): void {
    const { tx, ty, rot } = this.#transform;
    // translate happens in the current (rotated) frame: device offset is
    // the rotation of (x, y).
    const [ox, oy] = applyPoint({ tx: 0, ty: 0, rot }, x, y);
    this.#transform = { tx: tx + ox, ty: ty + oy, rot };
  }

  rotate(angle: number): void {
    const quarters = Math.round(angle / (Math.PI / 2));
    if (Math.abs(angle - quarters * (Math.PI / 2)) > 1e-9) {
      throw new Error('FakeContext2D: only 90° multiples are supported');
    }
    this.#transform = { ...this.#transform, rot: this.#transform.rot + quarters };
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    const { data, width, height } = this.canvas;
    // The rect maps to an axis-aligned box under 90° multiples.
    const corners = [
      applyPoint(this.#transform, x, y),
      applyPoint(this.#transform, x + w, y),
      applyPoint(this.#transform, x, y + h),
      applyPoint(this.#transform, x + w, y + h),
    ];
    const minX = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[0]))));
    const maxX = Math.min(width - 1, Math.ceil(Math.max(...corners.map((c) => c[0]))) - 1);
    const minY = Math.max(0, Math.floor(Math.min(...corners.map((c) => c[1]))));
    const maxY = Math.min(height - 1, Math.ceil(Math.max(...corners.map((c) => c[1]))) - 1);
    this.ops.push({ op: 'clearRect', dx: minX, dy: minY, dw: maxX - minX + 1, dh: maxY - minY + 1 });
    for (let py = minY; py <= maxY; py += 1) {
      for (let px = minX; px <= maxX; px += 1) {
        const idx = (py * width + px) * 4;
        data[idx] = 0;
        data[idx + 1] = 0;
        data[idx + 2] = 0;
        data[idx + 3] = 0;
      }
    }
  }

  createImageData(width: number, height: number): RenderImageData {
    return { data: new Uint8ClampedArray(width * height * 4), width, height };
  }

  putImageData(imageData: RenderImageData, dx: number, dy: number): void {
    if (this.#transform.rot % 4 !== 0 || this.#transform.tx !== 0 || this.#transform.ty !== 0) {
      throw new Error('FakeContext2D: putImageData requires an identity transform');
    }
    const { data, width, height } = this.canvas;
    this.ops.push({
      op: 'putImageData',
      dx,
      dy,
      dw: imageData.width,
      dh: imageData.height,
      sw: imageData.width,
      sh: imageData.height,
    });
    for (let sy = 0; sy < imageData.height; sy += 1) {
      const py = dy + sy;
      if (py < 0 || py >= height) continue;
      for (let sx = 0; sx < imageData.width; sx += 1) {
        const px = dx + sx;
        if (px < 0 || px >= width) continue;
        const s = (sy * imageData.width + sx) * 4;
        const d = (py * width + px) * 4;
        data[d] = imageData.data[s];
        data[d + 1] = imageData.data[s + 1];
        data[d + 2] = imageData.data[s + 2];
        data[d + 3] = imageData.data[s + 3];
      }
    }
  }

  getImageData(x: number, y: number, w: number, h: number): RenderImageData {
    if (this.#transform.rot % 4 !== 0) {
      throw new Error('FakeContext2D: getImageData requires a non-rotated transform');
    }
    const { data, width, height } = this.canvas;
    const out = new Uint8ClampedArray(w * h * 4);
    for (let sy = 0; sy < h; sy += 1) {
      for (let sx = 0; sx < w; sx += 1) {
        const px = x + sx;
        const py = y + sy;
        const d = (sy * w + sx) * 4;
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        const s = (py * width + px) * 4;
        out[d] = data[s];
        out[d + 1] = data[s + 1];
        out[d + 2] = data[s + 2];
        out[d + 3] = data[s + 3];
      }
    }
    return { data: out, width: w, height: h };
  }

  drawImage(
    source: CanvasImageSource,
    ...args: Array<number | CanvasImageSource>
  ): void {
    const src = source as unknown as FakeCanvas;
    if (!(src instanceof FakeCanvas)) {
      throw new Error('FakeContext2D: drawImage only accepts FakeCanvas sources');
    }
    let sx: number;
    let sy: number;
    let sw: number;
    let sh: number;
    let dx: number;
    let dy: number;
    let dw: number;
    let dh: number;
    if (args.length === 2) {
      // drawImage(image, dx, dy)
      [dx, dy] = args as [number, number];
      sx = 0;
      sy = 0;
      sw = src.width;
      sh = src.height;
      dw = sw;
      dh = sh;
    } else if (args.length === 6) {
      // drawImage(image, sx, sy, sw, sh, dx, dy)
      const [a, b, c, d, e, f] = args as number[];
      [dx, dy] = [e, f];
      [sx, sy, sw, sh] = [a, b, c, d];
      dw = sw;
      dh = sh;
    } else if (args.length === 8) {
      // drawImage(image, sx, sy, sw, sh, dx, dy, dw, dh)
      const [a, b, c, d, e, f, g, h] = args as number[];
      [sx, sy, sw, sh, dx, dy, dw, dh] = [a, b, c, d, e, f, g, h];
    } else {
      throw new Error('FakeContext2D: unsupported drawImage arity');
    }

    // Footprint record (device-space box) for order assertions.
    const corners = [
      applyPoint(this.#transform, dx, dy),
      applyPoint(this.#transform, dx + dw, dy),
      applyPoint(this.#transform, dx, dy + dh),
      applyPoint(this.#transform, dx + dw, dy + dh),
    ];
    const fx = Math.min(...corners.map((c) => c[0]));
    const fy = Math.min(...corners.map((c) => c[1]));
    const fw = Math.max(...corners.map((c) => c[0])) - fx;
    const fh = Math.max(...corners.map((c) => c[1])) - fy;
    this.ops.push({ op: 'drawImage', dx: fx, dy: fy, dw: fw, dh: fh, sw: src.width, sh: src.height });

    // Forward-map each source pixel centre (nearest sampling; exact for
    // integer scales and 90° multiples).
    const { data, width, height } = this.canvas;
    for (let j = 0; j < sh; j += 1) {
      for (let i = 0; i < sw; i += 1) {
        const localX = dx + ((i + 0.5) * dw) / sw;
        const localY = dy + ((j + 0.5) * dh) / sh;
        const [devX, devY] = applyPoint(this.#transform, localX, localY);
        const px = Math.floor(devX);
        const py = Math.floor(devY);
        if (px < 0 || px >= width || py < 0 || py >= height) continue;
        const s = ((sy + j) * src.width + (sx + i)) * 4;
        const d = (py * width + px) * 4;
        data[d] = src.data[s];
        data[d + 1] = src.data[s + 1];
        data[d + 2] = src.data[s + 2];
        data[d + 3] = src.data[s + 3];
      }
    }
  }
}

/** RGBA-backed canvas double. */
export class FakeCanvas implements RenderCanvas {
  width: number;
  height: number;
  data: Uint8ClampedArray;

  #ctx: FakeContext2D;

  constructor(width: number, height: number) {
    this.width = Math.max(0, Math.floor(width));
    this.height = Math.max(0, Math.floor(height));
    this.data = new Uint8ClampedArray(this.width * this.height * 4);
    this.#ctx = new FakeContext2D(this);
  }

  getContext(contextId: '2d'): FakeContext2D | null {
    return contextId === '2d' ? this.#ctx : null;
  }
}

/** Deterministic encode payload: magic + dims + raw RGBA (test-only). */
const FAKE_MAGIC = [0x53, 0x50, 0x4d, 0x4b]; // 'SPMK'

/**
 * `RenderDeps` over software canvases. `encode` produces a deterministic
 * binary blob (magic, dimensions, raw pixels) so byte-level determinism
 * can be asserted without a real encoder.
 */
export function createFakeRenderDeps(): RenderDeps & {
  /** Every canvas created, in order (for assertions). */
  created: FakeCanvas[];
} {
  const created: FakeCanvas[] = [];
  return {
    created,
    createCanvas(width, height) {
      const canvas = new FakeCanvas(width, height);
      created.push(canvas);
      return canvas;
    },
    async encode(canvas, format: RenderImageFormat): Promise<Blob> {
      const c = canvas as FakeCanvas;
      const header = new Uint8Array(12);
      header.set(FAKE_MAGIC, 0);
      new DataView(header.buffer).setUint32(4, c.width, true);
      new DataView(header.buffer).setUint32(8, c.height, true);
      const blobParts = [header, new Uint8Array(c.data)] as BlobPart[];
      return new Blob(blobParts, {
        type: format === 'webp' ? 'image/webp' : 'image/png',
      });
    },
  };
}

/** Read a fake canvas's pixels back as ImageData. */
export function readFakePixels(canvas: FakeCanvas): RenderImageData {
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('fake canvas has no 2D context');
  return ctx.getImageData(0, 0, canvas.width, canvas.height);
}

/** Pixel at (x, y) as [r, g, b, a]. */
export function pixelAt(pixels: RenderImageData, x: number, y: number): [number, number, number, number] {
  const idx = (y * pixels.width + x) * 4;
  return [pixels.data[idx], pixels.data[idx + 1], pixels.data[idx + 2], pixels.data[idx + 3]];
}
