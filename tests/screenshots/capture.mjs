/**
 * One-shot docs screenshot capture (WP8 ship).
 *
 * Serves the production build with `vite preview` (building first if dist/
 * is missing), drives headless Chromium through the import → pack → export
 * flow with the public/fixtures PNGs, and captures the running app into
 * docs/screenshots/:
 *
 *   ui-packed.png — three-pane UI with a packed atlas + stats readout
 *   export.png    — status bar after "Export ZIP" completed
 *
 * Run from the repo root:
 *
 *   node tests/screenshots/capture.mjs
 */

import { spawn } from 'node:child_process';
import { mkdir, access } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT_DIR = join(ROOT, 'docs', 'screenshots');
const FIXTURES = join(ROOT, 'public', 'fixtures');
const SPRITE_FILES = [
  'red-square.png',
  'green-square.png',
  'blue-tall.png',
  'yellow-dot.png',
].map((name) => join(FIXTURES, name));

// Avoid the e2e ports (4173 preview / 5199 dev) in case they are occupied.
const PORT = 4181;
const BASE_URL = `http://localhost:${PORT}/`;

function log(message) {
  console.log(`[capture] ${message}`);
}

async function waitForServer(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // server not up yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`server at ${url} did not become ready within ${timeoutMs}ms`);
}

/** Poll a DOM predicate via page.waitForFunction (no test-runner needed). */
async function waitForDom(page, predicate, description, timeoutMs = 30_000) {
  await page.waitForFunction(predicate, undefined, { timeout: timeoutMs });
  log(`ok: ${description}`);
}

const phasePacked = () =>
  /Packed via/.test(document.querySelector('.statusbar .status-phase')?.textContent ?? '');

const messagePacked = () =>
  /Packed 4 sprites into 1 bin/.test(
    document.querySelector('.statusbar .status-message')?.textContent ?? '',
  );

const canvasPainted = () => {
  const canvas = document.querySelector('canvas.preview-canvas');
  if (!canvas || canvas.width === 0 || canvas.height === 0) return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 0) return true;
  }
  return false;
};

const messageExported = () =>
  /Exported \d+ files as sprite-maker-atlas\.zip/.test(
    document.querySelector('.statusbar .status-message')?.textContent ?? '',
  );

async function main() {
  await mkdir(OUT_DIR, { recursive: true });

  // Ensure a fresh production bundle exists (the screenshots document the
  // shipped artifact, not the dev server).
  try {
    await access(join(ROOT, 'dist', 'index.html'));
  } catch {
    log('dist/ missing — running npm run build');
    const build = spawn('npm', ['run', 'build'], { cwd: ROOT, stdio: 'inherit' });
    const code = await new Promise((resolve) => build.on('exit', resolve));
    if (code !== 0) throw new Error(`npm run build failed (exit ${code})`);
  }

  const server = spawn(
    'npm',
    ['run', 'preview', '--', '--port', String(PORT), '--strictPort'],
    { cwd: ROOT, stdio: 'ignore' },
  );
  let browser;
  try {
    await waitForServer(BASE_URL);
    log(`preview server ready on :${PORT}`);

    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();

    await page.goto(BASE_URL);
    await page.getByRole('heading', { name: 'sprite-maker' }).waitFor();

    // Import the fixture sprites through the classic file input (J1 path).
    await page.getByTestId('import-images').setInputFiles(SPRITE_FILES);
    log('imported 4 fixture sprites');

    // Live pack runs automatically (debounced worker round-trip).
    await waitForDom(page, phasePacked, 'pack finished');
    await waitForDom(page, messagePacked, 'status bar reports packed bin');
    await waitForDom(page, canvasPainted, 'preview canvas painted', 15_000);

    // (a) Three-pane UI with the packed atlas visible.
    await page.screenshot({ path: join(OUT_DIR, 'ui-packed.png') });
    log('wrote docs/screenshots/ui-packed.png');

    // (b) Export result: trigger Export ZIP, wait for the download + the
    // post-export status message, then capture.
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('button', { name: 'Export ZIP' }).click(),
    ]);
    const fileName = download.suggestedFilename();
    if (fileName !== 'sprite-maker-atlas.zip') {
      throw new Error(`unexpected download name: ${fileName}`);
    }
    log(`export ZIP downloaded: ${fileName}`);
    await waitForDom(page, messageExported, 'status bar reports export');
    await page.screenshot({ path: join(OUT_DIR, 'export.png') });
    log('wrote docs/screenshots/export.png');
  } finally {
    await browser?.close();
    server.kill();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});