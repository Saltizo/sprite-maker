/**
 * WP7 no-OffscreenCanvas fallback e2e (SPEC §7.6 / §2-J6): the fallback
 * strategy is exercised end-to-end through the real app UI.
 *
 * Real feature detection is inverted with the `?packStrategy=main` URL
 * override (see `forcedPackStrategy` in `src/core/pack-client.ts`), so the
 * Chromium worker-capable environment deterministically takes the
 * chunked main-thread path — the exact code path an old-Safari/iOS device
 * without OffscreenCanvas would run. The status bar must report
 * "Packed via main-thread", the atlas must actually render, and the chunked
 * path must surface determinate progress while packing.
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the other e2e specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

test.skip(({ browserName }) => browserName !== 'chromium');

const FIXTURES = join(import.meta.dirname, '../../public/fixtures');
const SPRITE_FILES = ['red-square.png', 'green-square.png', 'blue-tall.png', 'yellow-dot.png'];

async function importSprites(page: Page) {
  await page.getByTestId('import-images').setInputFiles(
    SPRITE_FILES.map((file) => join(FIXTURES, file)),
  );
}

/**
 * Record every determinate percent the progress bar ever renders, via a
 * MutationObserver installed before packing starts. Polling from Node is
 * too coarse: a small pack can finish between two polls.
 */
async function installProgressRecorder(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __maxDeterminatePercent?: number };
    w.__maxDeterminatePercent = 0;
    const note = (el: Element) => {
      if (el.getAttribute('data-determinate') !== 'true') return;
      const pct = Number(el.getAttribute('data-percent') ?? '0');
      if (pct > (w.__maxDeterminatePercent ?? 0)) w.__maxDeterminatePercent = pct;
    };
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'attributes' && m.target instanceof Element) note(m.target);
        m.addedNodes.forEach((n) => {
          if (!(n instanceof Element)) return;
          if (n.matches('[data-testid="pack-progress"]')) note(n);
          n.querySelectorAll('[data-testid="pack-progress"]').forEach(note);
        });
      }
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-determinate', 'data-percent'],
    });
  });
}

/** Alpha-scan the preview canvas; returns true once any pixel is drawn. */
async function canvasHasPixels(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const el = document.querySelector('canvas.preview-canvas');
    if (!(el instanceof HTMLCanvasElement) || el.width === 0 || el.height === 0) return false;
    const ctx = el.getContext('2d');
    if (!ctx) return false;
    const { data } = ctx.getImageData(0, 0, el.width, el.height);
    for (let i = 3; i < data.length; i += 4) {
      if (data[i] > 0) return true;
    }
    return false;
  });
}

test('?packStrategy=main packs via the main-thread fallback (J6)', async ({ page }) => {
  await page.goto('/?packStrategy=main');
  await importSprites(page);

  // The decisive assertion: the run really went through the fallback.
  await expect(page.locator('.statusbar .status-phase')).toHaveText('Packed via main-thread', {
    timeout: 30_000,
  });

  // …and the fallback produced real output: stats render + atlas pixels.
  await expect(page.locator('.preview-stats')).toContainText(/4 sprites/);
  await expect
    .poll(() => canvasHasPixels(page), { timeout: 15_000, message: 'fallback atlas never painted' })
    .toBe(true);
});

test('fallback run shows determinate progress while packing', async ({ page }) => {
  await page.goto('/?packStrategy=main');
  await installProgressRecorder(page);
  await importSprites(page);

  await expect(page.locator('.statusbar .status-phase')).toHaveText('Packed via main-thread', {
    timeout: 30_000,
  });

  // The observer saw the determinate bar at least once during the run.
  const maxPercent = await page.evaluate(
    () => (window as unknown as { __maxDeterminatePercent?: number }).__maxDeterminatePercent ?? 0,
  );
  expect(maxPercent, 'determinate progress bar never rendered on the fallback path').toBeGreaterThan(
    0,
  );
});

test('default detection uses the worker in a capable browser', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await expect(page.locator('.statusbar .status-phase')).toHaveText('Packed via worker', {
    timeout: 30_000,
  });
});

test('?packStrategy=worker forces the worker path explicitly', async ({ page }) => {
  await page.goto('/?packStrategy=worker');
  await importSprites(page);
  await expect(page.locator('.statusbar .status-phase')).toHaveText('Packed via worker', {
    timeout: 30_000,
  });
});
