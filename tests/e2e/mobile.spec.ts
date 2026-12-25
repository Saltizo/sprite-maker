/**
 * WP7 mobile layout e2e (SPEC §3 narrow layout, §7.6): at a 390 px phone
 * viewport the panes stack vertically, settings live in an off-canvas
 * drawer, there is no horizontal overflow, and touch targets meet the
 * ≥40 px guideline. The full import→pack flow runs once at mobile size to
 * prove the layout is functional, not just cosmetic.
 *
 * Only Chromium is provisioned for this repo; other browser projects are
 * skipped (same gating as the other e2e specs).
 */

import { expect, test, type Page } from '@playwright/test';
import { join } from 'node:path';

test.skip(({ browserName }) => browserName !== 'chromium');

const FIXTURES = join(import.meta.dirname, '../../public/fixtures');
const SPRITE_FILES = ['red-square.png', 'green-square.png', 'blue-tall.png', 'yellow-dot.png'];

test.use({ viewport: { width: 390, height: 844 } });

async function importSprites(page: Page) {
  await page.getByTestId('import-images').setInputFiles(
    SPRITE_FILES.map((file) => join(FIXTURES, file)),
  );
}

test('panes stack vertically at 390px (list above preview)', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 30_000,
  });

  const list = await page.locator('.pane-list').boundingBox();
  const preview = await page.locator('.pane-preview').boundingBox();
  expect(list, 'sprite list missing').not.toBeNull();
  expect(preview, 'preview missing').not.toBeNull();

  // Stacked: the list sits fully above the preview (no side-by-side split).
  expect(list!.y + list!.height).toBeLessThanOrEqual(preview!.y + 1);
  // Both span the viewport width.
  expect(list!.width).toBeGreaterThan(360);
  expect(preview!.width).toBeGreaterThan(360);
});

test('settings drawer is off-canvas by default and toggles open/closed', async ({ page }) => {
  await page.goto('/');

  const toggle = page.locator('.settings-toggle');
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toHaveAttribute('aria-controls', 'settings-panel');

  // Closed: the fixed drawer is slid off-screen to the right (transform),
  // so it has no interactive footprint inside the viewport.
  const closedLeft = await page.locator('#settings-panel').evaluate((el) => {
    const rect = el.getBoundingClientRect();
    return rect.left;
  });
  expect(closedLeft).toBeGreaterThanOrEqual(390);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#settings-panel.is-open')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  // The drawer slides in via a 0.18s transform transition — wait for it to
  // settle before measuring. It is `position: fixed; right: 0`, so while it
  // opens its right edge decreases monotonically toward the viewport edge;
  // once that happens the geometry can only improve.
  await expect
    .poll(
      async () =>
        page.locator('#settings-panel').evaluate((el) => el.getBoundingClientRect().right),
      { timeout: 5_000, message: 'drawer never finished sliding in' },
    )
    .toBeLessThanOrEqual(390.5);
  const box = await page.locator('#settings-panel').boundingBox();
  expect(box).not.toBeNull();
  // Drawer opens inside the viewport (not pushed off-screen).
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(391);

  await page.locator('.settings-close').click();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect
    .poll(
      async () =>
        page.locator('#settings-panel').evaluate((el) => el.getBoundingClientRect().left),
      { timeout: 5_000, message: 'drawer never finished sliding out' },
    )
    .toBeGreaterThanOrEqual(390);
});

test('no horizontal overflow at 390px, even with content', async ({ page }) => {
  await page.goto('/');
  await importSprites(page);
  await expect(page.locator('.statusbar .status-phase')).toHaveText(/Packed via/, {
    timeout: 30_000,
  });
  // Open the drawer too — the fixed panel must not widen the page.
  await page.locator('.settings-toggle').click();
  await expect(page.locator('#settings-panel.is-open')).toHaveCount(1);

  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth + 1);
});

test('touch targets are at least 40px tall on mobile', async ({ page }) => {
  await page.goto('/');

  // Primary controls: import trigger, settings toggle/close, menu entries.
  await page.locator('.settings-toggle').click();
  await expect(page.locator('#settings-panel.is-open')).toHaveCount(1);

  const short = await page.evaluate(() => {
    const selectors = [
      '.topbar .btn',
      '.settings-toggle',
      '.settings-close',
      '.import-menu-list button',
    ];
    const tooShort: string[] = [];
    for (const selector of selectors) {
      for (const el of document.querySelectorAll(selector)) {
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 && rect.height === 0) continue; // hidden entries
        if (rect.height < 40) {
          tooShort.push(`${selector} → ${Math.round(rect.height)}px`);
        }
      }
    }
    return tooShort;
  });
  expect(short, `touch targets under 40px: ${short.join(', ')}`).toEqual([]);
});

test('checkbox controls are comfortably tappable on mobile', async ({ page }) => {
  await page.goto('/');
  await page.locator('.settings-toggle').click();
  await expect(page.locator('#settings-panel.is-open')).toHaveCount(1);

  const small = await page.evaluate(() => {
    let count = 0;
    for (const el of document.querySelectorAll('#settings-panel input[type="checkbox"]')) {
      const rect = el.getBoundingClientRect();
      if (rect.height < 18) count += 1;
    }
    return count;
  });
  expect(small).toBe(0);
});
