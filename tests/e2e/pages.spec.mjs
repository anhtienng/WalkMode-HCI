// Home, Demo, Sensor monitor and Sessions pages: they work with touch input and log no console errors.

import { test, expect } from '@playwright/test';
import * as H from './helpers.mjs';
import { CONFIG } from '../../js/config.js';

const stats = (page) => page.locator('.task-footer .row > span').first();
const counts = async (page) => {
  const m = (await stats(page).textContent()).match(/✓ (\d+)\s+✗ (\d+)\s+miss (\d+)/);
  return { hit: +m[1], err: +m[2], miss: +m[3] };
};

test('Home, Demo, Sensor monitor and Sessions pages', async ({ page }, testInfo) => {
  const issues = H.watchConsole(page);
  await page.waitForTimeout(testInfo.parallelIndex * 1500); // stagger the first loads (see helpers.mjs)
  const link = (name) => page.getByRole('link', { name });
  const btn = (name) => page.getByRole('button', { name, exact: true });
  const mode = () => page.locator('html').getAttribute('data-mode');
  const pill = page.locator('#mode-pill');

  await test.step('Home', async () => {
    await H.openApp(page, '/?sim=1');
    await expect(page.getByRole('heading', { name: 'WalkMode', exact: true })).toBeVisible();
    await expect(page.getByText('Simulated sensor (desktop)')).toBeVisible();
    await expect(page.locator('.menu-item')).toHaveCount(4); // no Resume entry yet
    await expect(pill).toBeHidden();
  });

  await test.step('Demo: taps, forced layouts and Auto', async () => {
    await link(/^Demo/).tap();
    await expect(page.locator('.demo-bar')).toBeVisible();
    await expect(page.locator('.demo-bar button[aria-pressed="true"]')).toHaveText(['Apps', 'Auto']);
    await expect(pill).toBeVisible();
    expect(await mode()).toBe('standard');
    await expect(page.locator('.prompt-progress')).toHaveText('1');
    await page.waitForTimeout(300);

    // right app, wrong app, gap
    let name = (await page.locator('.prompt-text b').textContent()).trim();
    await H.tapEl(page, page.locator(`.app-tile[aria-label="${name}"] .app-icon`));
    await expect.poll(() => counts(page)).toEqual({ hit: 1, err: 0, miss: 0 });
    await expect(page.locator('.prompt-progress')).toHaveText('2');
    await page.waitForTimeout(300);
    name = (await page.locator('.prompt-text b').textContent()).trim();
    await H.tapEl(page, page.locator(`.app-tile:not([aria-label="${name}"]) .app-icon`).nth(6));
    await expect.poll(() => counts(page)).toEqual({ hit: 0 + 1, err: 1, miss: 0 });
    const tiles = await page.locator('.app-tile').evaluateAll((els) => els.slice(0, 2).map((e) => e.getBoundingClientRect().toJSON()));
    await H.tapPoint(page, (tiles[0].right + tiles[1].left) / 2, tiles[0].top + tiles[0].width / 2);
    await expect.poll(() => counts(page)).toEqual({ hit: 1, err: 1, miss: 1 });

    // forced layouts apply immediately
    await btn('Walking').tap();
    await H.waitForMode(page, 'walking', 2000);
    await expect(pill).toHaveText('Walking mode');
    await expect(page.locator('.app-icon').first()).toHaveCSS('width', '64px');
    await btn('Standard').tap();
    await H.waitForMode(page, 'standard', 2000);
    await expect(page.locator('.app-icon').first()).toHaveCSS('width', '40px');

    // Auto follows the (simulated) detector, after the 700 ms touch-idle delay
    await btn('Auto').tap();
    expect(await mode()).toBe('standard');
    await H.tapEl(page, page.getByRole('button', { name: 'Sim: still' }));
    await expect(page.getByRole('button', { name: 'Sim: walking' })).toBeVisible();
    await H.waitForMode(page, 'walking', 10_000);
    await H.tapEl(page, page.getByRole('button', { name: 'Sim: walking' }));
    await H.waitForMode(page, 'standard', 12_000);

    // the other two tasks
    await btn('Contacts').tap();
    await expect(page.locator('.contact-row').first()).toBeVisible();
    await page.waitForTimeout(400);
    const before = await counts(page);
    await H.tapEl(page, page.locator('.contact-row').nth(2));
    await expect.poll(() => counts(page)).not.toEqual(before);
    await btn('Settings').tap();
    await expect(page.locator('.settings-title')).toHaveText('Settings');
    await page.waitForTimeout(400);
    await H.tapEl(page, page.locator('button.set-row').first());
    await expect(page.locator('.back-btn')).toBeVisible();

    // leaving the demo restores the standard layout and hides the pill
    await H.tapEl(page, page.locator('.appbar-title'));
    await expect(page.getByRole('heading', { name: 'WalkMode', exact: true })).toBeVisible();
    expect(await mode()).toBe('standard');
    await expect(pill).toBeHidden();
  });

  await test.step('Sensor monitor', async () => {
    await link(/^Sensor monitor/).tap();
    await expect(page.getByRole('heading', { name: 'Sensor monitor' })).toBeVisible();
    await expect(page.locator('.big-state')).toHaveText('Stationary');
    await expect(page.locator('.kv dd').first()).toHaveText(/^Simulated · \d+ readings\/s$/);
    // plain-language labels, and no "null" from empty slots in the Source card
    await expect(page.locator('.page')).not.toContainText('σ');
    await expect(page.locator('.slider-row').nth(0)).toContainText('Walk threshold');
    await expect(page.locator('.slider-row').nth(1)).toContainText('Stop threshold');
    await expect(page.locator('.card', { has: page.locator('strong', { hasText: /^Source$/ }) })).not.toContainText('null');
    // the plot is drawn
    await expect.poll(() => page.locator('canvas').evaluate((c) => {
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i]) n++;
      return n;
    })).toBeGreaterThan(500);
    // keyboard W toggles simulated walking; the detector follows
    await page.keyboard.press('w');
    await expect(btn('Sim: walking (W)')).toBeVisible();
    await expect(page.locator('.big-state')).toHaveText('Walking', { timeout: 10_000 });
    await btn('Sim: walking (W)').tap(); // below the fold: tap() scrolls it into view
    await expect(page.locator('.big-state')).toHaveText('Stationary', { timeout: 12_000 });
    // thresholds: change, save on the device, reset
    const enter = page.locator('.slider-row').first();
    await enter.locator('input').evaluate((el) => { el.value = '0.8'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect(enter).toContainText('0.80');
    expect(await page.evaluate(() => window.walkmode.motion.thresholds.enterSigma)).toBe(0.8);
    // delays: change, applied to the detector live
    const onDelay = page.locator('.slider-row', { hasText: 'Turn-on delay' });
    const offDelay = page.locator('.slider-row', { hasText: 'Turn-off delay' });
    await expect(onDelay).toContainText(`${CONFIG.detector.enterHoldSec.toFixed(1)} s`);
    await onDelay.locator('input').evaluate((el) => { el.value = '1.5'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await offDelay.locator('input').evaluate((el) => { el.value = '3'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await expect(onDelay).toContainText('1.5 s');
    await expect(offDelay).toContainText('3.0 s');
    expect(await page.evaluate(() => window.walkmode.motion.detector.p)).toMatchObject({ enterHoldSec: 1.5, exitHoldSec: 3 });
    await btn('Save on this device').tap();
    await expect(page.getByText('Saved on this device.')).toBeVisible();
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('walkmode:thresholds'))))
      .toMatchObject({ enterSigma: 0.8, enterHoldSec: 1.5, exitHoldSec: 3 });
    // saved settings survive a reload
    await H.reloadApp(page);
    expect(await page.evaluate(() => window.walkmode.motion.thresholds)).toMatchObject({ enterSigma: 0.8, enterHoldSec: 1.5, exitHoldSec: 3 });
    await expect(onDelay).toContainText('1.5 s');
    await btn('Reset').tap();
    await expect(page.getByText('Reset to defaults.')).toBeVisible();
    await expect(enter).toContainText('0.60');
    await expect(onDelay).toContainText(`${CONFIG.detector.enterHoldSec.toFixed(1)} s`);
    await expect(offDelay).toContainText(`${CONFIG.detector.exitHoldSec.toFixed(1)} s`);
    expect(await page.evaluate(() => window.walkmode.motion.thresholds)).toEqual({
      enterSigma: CONFIG.detector.enterSigma, exitSigma: CONFIG.detector.exitSigma,
      enterHoldSec: CONFIG.detector.enterHoldSec, exitHoldSec: CONFIG.detector.exitHoldSec,
    });
    expect(await page.evaluate(() => localStorage.getItem('walkmode:thresholds'))).toBeNull();
    // stop and restart the simulation
    await btn('Stop simulation').tap();
    await expect(btn('Simulate')).toBeVisible();
    await btn('Simulate').tap();
    await expect(btn('Stop simulation')).toBeVisible();
  });

  await test.step('Sessions: empty, in-progress session, resume, export, delete', async () => {
    await H.tapEl(page, page.locator('.appbar-title'));
    await link(/^Sessions & export/).tap();
    await expect(page.getByText('No sessions yet.')).toBeVisible();

    // start a session (no questions: the ID is assigned) and leave it at the first block's intro
    await H.tapEl(page, page.locator('.appbar-title'));
    await link(/^New study session/).tap();
    await expect(page.getByRole('heading', { name: 'Participant P01' })).toBeVisible();
    await btn('Start').tap();
    await expect(page.getByRole('heading', { name: 'Walk the route' })).toBeVisible();
    await page.goBack(); // the header title is disabled during a study; the browser back button leaves it
    await expect(page.getByRole('heading', { name: 'WalkMode', exact: true })).toBeVisible();
    await expect(link(/^Resume P01/)).toBeVisible();
    await expect(link(/^Resume P01/)).toContainText('0/2 blocks done');

    await link(/^Sessions & export/).tap();
    const card = page.locator('.card', { hasText: 'P01 · in-progress' });
    await expect(card).toBeVisible();
    const [dl] = await Promise.all([page.waitForEvent('download'), card.getByRole('button', { name: 'Download JSON (complete data)' }).tap()]);
    expect(dl.suggestedFilename()).toMatch(/^walkmode_P01_\d{8}-\d{4}\.json$/);
    const saved = JSON.parse(await (await import('node:fs')).promises.readFile(await dl.path(), 'utf8'));
    expect(saved).toMatchObject({ participantId: 'P01', status: 'in-progress', blocks: [] });

    await card.getByRole('link', { name: 'Resume' }).tap();
    await expect(page.getByRole('heading', { name: 'Walk the route' })).toBeVisible();
    await page.goBack();
    await expect(page.getByRole('heading', { name: 'Sessions' })).toBeVisible();

    const del = page.locator('.card', { hasText: 'P01 · in-progress' }).getByRole('button', { name: 'Delete' });
    await del.tap();
    await page.locator('.card', { hasText: 'P01 · in-progress' }).getByRole('button', { name: 'Tap again to delete' }).tap();
    await expect(page.getByText('No sessions yet.')).toBeVisible();
    await H.tapEl(page, page.locator('.appbar-title'));
    await expect(page.locator('.menu-item')).toHaveCount(4);
  });

  expect(issues.errors, 'console errors').toEqual([]);
  if (issues.infra.length) testInfo.annotations.push({ type: 'dev-server', description: `${issues.infra.length} connection resets (retried)` });
});
