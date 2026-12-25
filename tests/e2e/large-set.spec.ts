/**
 * WP7 large-set e2e (SPEC §7.6 / §2-J6): the committed 600-sprite ZIP goes
 * through the real import → decode → pack → warn UI flow.
 *
 * Verifies at browser scale:
 *  - all 600 sprites import and are listed,
 *  - the §4 pixel-budget warning banner appears (the set sits at ~91% of
 *    a 2048² bin — above the 0.9 threshold),
 *  - packing completes without a UI freeze (rAF keeps ticking while the
 *    pack runs; wall time recorded),
 *  - the chunked main-thread fallback path also completes for the full set
 *    (the path an OffscreenCanvas-less mobile device takes), and surfaces
 *    determinate progress along the way.
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the other e2e specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

test.skip(({ browserName }) => browserName !== 'chromium');

// 600 PNG decodes + pack on potentially slow CI hardware: give each test
// generous headroom (measured ~0.5 s locally, 100×+ safety margin).
test.setTimeout(240_000);

const LARGE_ZIP = join(import.meta.dirname, '../../public/fixtures/large-600.zip');

/** Record every determinate percent the progress bar ever renders. */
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

/** Import the ZIP, count rAF ticks during the run, return elapsed ms. */
async function importLargeSetAndTime(page: Page): Promise<number> {
  const start = Date.now();
  // Instrument main-thread liveness BEFORE importing: count animation frames
  // while the pipeline runs. A frozen UI stops ticking rAF entirely.
  await page.evaluate(() => {
    const w = window as unknown as { __rafTicks?: number };
    w.__rafTicks = 0;
    const tick = () => {
      w.__rafTicks = (w.__rafTicks ?? 0) + 1;
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });

  await page.getByTestId('import-zip').setInputFiles(LARGE_ZIP);
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 180_000,
  });

  const elapsed = Date.now() - start;
  const ticks = await page.evaluate(
    () => (window as unknown as { __rafTicks?: number }).__rafTicks ?? 0,
  );
  console.info(`[wp7-e2e] 600-sprite import→packed in ${elapsed} ms; ${ticks} rAF ticks (UI alive)`);
  // Responsiveness proxy: a live event loop keeps ticking through the run;
  // require at least one tick per 500 ms of the run (rAF is ~16.7 ms).
  expect(ticks, 'main thread appears frozen during the pack').toBeGreaterThanOrEqual(
    Math.max(1, Math.floor(elapsed / 500)),
  );
  return elapsed;
}

test('600-sprite ZIP imports, warns on budget, packs (worker path)', async ({ page }) => {
  await page.goto('/');
  await importLargeSetAndTime(page);

  // All 600 sprites made it through ingest.
  await expect(page.locator('.pane-list .pane-meta')).toContainText('600/600 included');

  // §4 pixel-budget warning: ~91% of a 2048² bin exceeds the 0.9 threshold.
  const banner = page.getByTestId('memory-warning-banner');
  await expect(banner).toBeVisible();
  await expect(banner).toContainText(/budget|capacity|atlas|pixels/i);

  // Pack stats agree with the set size.
  await expect(page.locator('.preview-stats')).toContainText('600 sprites');
});

test('600-sprite set packs on the chunked main-thread fallback with progress', async ({
  page,
}) => {
  await page.goto('/?packStrategy=main');
  await installProgressRecorder(page);

  await page.getByTestId('import-zip').setInputFiles(LARGE_ZIP);
  await expect(page.locator('.statusbar .status-phase')).toHaveText('Packed via main-thread', {
    timeout: 180_000,
  });
  await expect(page.locator('.pane-list .pane-meta')).toContainText('600/600 included');

  // The chunked fallback surfaced determinate progress during the run.
  const maxPercent = await page.evaluate(
    () => (window as unknown as { __maxDeterminatePercent?: number }).__maxDeterminatePercent ?? 0,
  );
  expect(maxPercent, 'determinate progress never rendered on the fallback path').toBeGreaterThan(0);
});
