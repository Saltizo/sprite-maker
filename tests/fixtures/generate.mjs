/**
 * Deterministic fixture generator (WP5 e2e smoke).
 *
 * Writes small RGBA PNGs + one non-image file into this directory with a
 * dependency-free Node encoder (zlib + hand-rolled PNG chunks), so the
 * smoke spec has stable inputs without binary blobs in review diffs.
 *
 * Regenerate: `node tests/fixtures/generate.mjs`
 */

import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// Fixtures live under public/ so both the dev server (:5199) and the
// preview server (:4173) serve them (the drop test fetches one by URL).
const outDir = join(here, '..', '..', 'public', 'fixtures');

// ---- Minimal PNG encoder (8-bit RGBA, filter none) -----------------------

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(typeAndData), 0);
  return Buffer.concat([length, typeAndData, crc]);
}

/** Build a PNG from a per-pixel callback. */
function makePng(width, height, pixelAt) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // colour type: RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter: none
    for (let x = 0; x < width; x += 1) {
      const [r, g, b, a] = pixelAt(x, y);
      const o = rowStart + 1 + x * 4;
      raw[o] = r;
      raw[o + 1] = g;
      raw[o + 2] = b;
      raw[o + 3] = a;
    }
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---- Fixtures ------------------------------------------------------------

mkdirSync(outDir, { recursive: true });

/** Solid red with a 2px fully transparent border (trimmable). */
const redSquare = makePng(32, 32, (x, y) =>
  x < 2 || y < 2 || x >= 30 || y >= 30 ? [0, 0, 0, 0] : [235, 64, 52, 255],
);

/** Solid green, no border. */
const greenSquare = makePng(24, 24, () => [72, 199, 116, 255]);

/** Tall blue rectangle. */
const blueTall = makePng(16, 48, () => [64, 128, 255, 255]);

/** Mostly-transparent 32×32 with a centered 10×10 yellow dot. */
const yellowDot = makePng(32, 32, (x, y) =>
  x >= 11 && x < 21 && y >= 11 && y < 21 ? [255, 214, 79, 255] : [0, 0, 0, 0],
);

writeFileSync(join(outDir, 'red-square.png'), redSquare);
writeFileSync(join(outDir, 'green-square.png'), greenSquare);
writeFileSync(join(outDir, 'blue-tall.png'), blueTall);
writeFileSync(join(outDir, 'yellow-dot.png'), yellowDot);
writeFileSync(
  join(outDir, 'notes.txt'),
  'Not an image — the smoke spec uses this to verify per-file error isolation (SPEC §2-J6).\n',
);

console.log('Wrote fixtures: red-square.png green-square.png blue-tall.png yellow-dot.png notes.txt');