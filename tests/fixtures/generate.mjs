/**
 * Deterministic fixture generator (WP5 e2e smoke).
 *
 * Writes small RGBA PNGs + one non-image file into this directory with a
 * dependency-free Node encoder (zlib + hand-rolled PNG chunks), so the
 * smoke spec has stable inputs without binary blobs in review diffs.
 *
 * Regenerate: `node tests/fixtures/generate.mjs`
 */

import { deflateRawSync, deflateSync } from 'node:zlib';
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

// ---- WP7 large set: 600 deterministic sprites (SPEC §7.6) ----------------
//
// Dimensions/pixels mirror `tests/fixtures/largeSet.ts` (mulberry32 + the
// same spec loop) — keep both in sync; the unit tests cross-verify the
// committed ZIP against that module. Output:
//   public/fixtures/large-600.zip   (STORE entries, deterministic bytes)
//   tests/fixtures/large-manifest.json (dims + utilisation for assertions)

/** mulberry32 — identical to tests/fixtures/largeSet.ts. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const LARGE_SEED = 20261225;
const LARGE_COUNT = 600;
const CAPACITY = 2048 * 2048;

function largeSetSpecs() {
  const rand = mulberry32(LARGE_SEED);
  const specs = [];
  for (let i = 0; i < LARGE_COUNT; i += 1) {
    const large = rand() < 0.47;
    const side = large ? 64 + Math.floor(rand() * 97) : 8 + Math.floor(rand() * 41);
    specs.push({ index: i, name: `large-${String(i).padStart(3, '0')}.png`, width: side, height: side });
  }
  return specs;
}

function largeSetPixelAt(index, x, y, width, height) {
  const bordered = index % 3 === 0;
  if (bordered && (x < 2 || y < 2 || x >= width - 2 || y >= height - 2)) {
    return [0, 0, 0, 0];
  }
  const c1 = [(index * 37) & 0xff, (index * 91) & 0xff, (index * 53) & 0xff];
  const c2 = [(index * 17 + 40) & 0xff, (index * 29 + 90) & 0xff, (index * 61 + 10) & 0xff];
  const stripe = ((x + y) >> 3) % 2 === 0 ? c1 : c2;
  return [stripe[0], stripe[1], stripe[2], 255];
}

/** Minimal ZIP writer (DEFLATE method 8, fixed DOS date) — deterministic. */
function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    // ZIP method 8 stores *raw* deflate (RFC1951) — not the zlib wrapper
    // (RFC1950) that deflateSync produces for PNG IDAT.
    const deflated = deflateRawSync(data, { level: 9 });
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(8, 8); // method: deflate
    local.writeUInt16LE(0, 10); // mod time (fixed 00:00:00)
    local.writeUInt16LE(0x21, 12); // mod date: 1980-01-01
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(deflated.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, nameBytes, deflated);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt16LE(8, 10); // method: deflate
    central.writeUInt16LE(0, 12); // time
    central.writeUInt16LE(0x21, 14); // date
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(deflated.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30); // extra
    central.writeUInt16LE(0, 32); // comment
    central.writeUInt16LE(0, 34); // disk start
    central.writeUInt16LE(0, 36); // internal attrs
    central.writeUInt32LE(0, 38); // external attrs
    central.writeUInt32LE(offset, 42); // local header offset
    centrals.push(central, nameBytes);

    offset += local.length + nameBytes.length + deflated.length;
  }

  const centralDir = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4); // disk
  eocd.writeUInt16LE(0, 6); // disk with CD
  eocd.writeUInt16LE(entries.length, 8); // entries on disk
  eocd.writeUInt16LE(entries.length, 10); // total entries
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16); // CD offset
  eocd.writeUInt16LE(0, 20); // comment length
  return Buffer.concat([...locals, centralDir, eocd]);
}

const largeSpecs = largeSetSpecs();
const largeEntries = largeSpecs.map((spec) => ({
  name: spec.name,
  data: makePng(spec.width, spec.height, (x, y) =>
    largeSetPixelAt(spec.index, x, y, spec.width, spec.height),
  ),
}));

const zipPath = join(outDir, 'large-600.zip');
const zipBuffer = makeZip(largeEntries);
writeFileSync(zipPath, zipBuffer);

const totalPixels = largeSpecs.reduce((sum, s) => sum + s.width * s.height, 0);
const utilization = totalPixels / CAPACITY;
writeFileSync(
  join(here, 'large-manifest.json'),
  `${JSON.stringify(
    {
      seed: LARGE_SEED,
      count: LARGE_COUNT,
      capacity: { maxWidth: 2048, maxHeight: 2048 },
      totalSourcePixels: totalPixels,
      utilization: Math.round(utilization * 1e6) / 1e6,
      sprites: largeSpecs.map(({ name, width, height }) => ({ name, width, height })),
    },
    null,
    2,
  )}\n`,
  'utf8',
);

const zipBytes = largeEntries.reduce((sum, e) => sum + e.data.length, 0);
console.log(
  `Wrote large set: ${LARGE_COUNT} sprites → ${zipPath} ` +
    `(${(zipBuffer.length / 1024).toFixed(1)} KB zipped, ${(zipBytes / 1024 / 1024).toFixed(1)} MB raw PNG bytes, ` +
    `utilisation ${(utilization * 100).toFixed(1)}% of 2048²)`,
);