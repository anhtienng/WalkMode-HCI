// Full study session as participant P99, driven with real touch input:
//   setup → simulated sensor → calibration → practice → 4 blocks (+ NASA-TLX) → survey → export,
// with deliberate wrong taps, gap/label taps, a list scroll, a held finger during a layout change,
// a block restart, a reload in the middle of a block and a reload during a TLX.
// The exported JSON is then checked against what was actually done and run through analyze.py.

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as H from './helpers.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PID = 'P99';
// P99 → Latin-square row index 2 (participant number 99 → (99 − 1) mod 4 = 2).
const ORDER = ['WM-STAND', 'WM-WALK', 'STD-WALK', 'STD-STAND'];
const COND_TEXT = {
  'STD-STAND': ['Standard', 'Standing'], 'STD-WALK': ['Standard', 'Walking'],
  'WM-STAND': ['WalkMode', 'Standing'], 'WM-WALK': ['WalkMode', 'Walking'],
};
const TRIALS = { grid: 10, list: 6, nav: 5 };
const PRACTICE = { grid: 2, list: 1, nav: 1 };
const TASKS = ['grid', 'list', 'nav'];
const tlxValues = (block) => [20, 35, 50, 65, 80, 90].map((v) => Math.min(95, v + 5 * block));
// Write the report figures only when asked (npm run screenshots), and only from the iPhone 14 WebKit run.
const SAVE_REPORT_SHOTS = process.env.E2E_SAVE_SCREENSHOTS === '1';

/** What to do in each trial, besides tapping the right target. */
function plan(block, attempt, task, trial) {
  const k = [];
  if (block === -1) return task === 'grid' && trial === 0 ? ['gap'] : [];
  if (task === 'grid') {
    if (block === 0 && attempt === 0 && trial === 2) return ['restart'];
    if (trial === 0) k.push('shot', 'gap', 'wrong');
    if (trial === 2) k.push('wrong');
    if (block === 3 && trial === 3) k.push('chrome');
    if (block === 2 && trial === 4) k.push('skip');
  }
  if (task === 'list') {
    if (block === 1 && attempt === 0 && trial === 2) return ['reload'];
    if (trial === 0) k.push('shot', 'scroll', 'header', 'wrong', 'gap');
  }
  if (task === 'nav') {
    if (trial === 0) k.push('shot', ...(block === 1 ? ['hold'] : []), 'wrong-cat', 'label', 'wrong-toggle');
    if (trial === 1) k.push('gap');
  }
  return k;
}

class Walkthrough {
  constructor(page, testInfo) {
    this.page = page;
    this.info = testInfo;
    this.chromium = H.engine(page) === 'chromium';
    this.iphone14 = testInfo.project.name.endsWith('iphone14');
    this.expected = new Map(); // `${block}#${attempt}` → [[seq, cls], …] in tap order
    this.attempts = new Map(); // block → attempt number
    this.block = -1;
    this.cond = null;
    this.seq = 0;
    this.seqBase = 0;
    this.practiceLayout = 'standard';
    this.trialModes = [];      // live check of data-mode at each trial start
    this.gridFit = [];         // walking-mode grid fit, measured on screen
    this.tlx = {};             // block → values tapped
    this.dialogs = [];
    this.notes = [];
    this.shotsDir = testInfo.outputPath('screenshots');
    fs.mkdirSync(this.shotsDir, { recursive: true });
  }

  get attempt() { return this.attempts.get(this.block) || 0; }
  key(block = this.block, attempt = this.attempt) { return `${block}#${attempt}`; }
  exp(cls) {
    const k = this.key();
    if (!this.expected.has(k)) this.expected.set(k, []);
    this.expected.get(k).push([this.seq, cls]);
  }

  btn(name) { return this.page.getByRole('button', { name, exact: true }); }
  async tapBtn(name) { await this.btn(name).tap(); }
  mode() { return this.page.locator('html').getAttribute('data-mode'); }
  heading(name) { return this.page.getByRole('heading', { name, exact: true }); }

  // ------------------------------------------------------------ screens

  async setup() {
    const p = this.page;
    await H.openApp(p, '/?sim=1');
    await expect(p.getByText('Simulated sensor (desktop)')).toBeVisible();
    await p.getByRole('link', { name: /New study session/ }).tap();
    await expect(this.heading('New session')).toBeVisible();
    const id = p.locator('.card').first().locator('input.input');
    await id.fill(PID);
    await expect(p.locator('.seg button[aria-pressed="true"]', { hasText: 'Row 3' })).toBeVisible();
    await expect(p.locator('ol li')).toHaveText(ORDER.map((c) => COND_TEXT[c].join(' · ')));
    const field = (t) => p.locator('.field', { hasText: t });
    await field('Grip').getByRole('button', { name: 'One hand, thumb' }).tap();
    await field('Age range').getByRole('button', { name: '25–34' }).tap();
    await field('Gender').locator('input').fill('test');
    await field('Handedness').getByRole('button', { name: 'Right' }).tap();
    await field('Own phone').getByRole('button', { name: 'iPhone' }).tap();
    await field('Phone use per day').getByRole('button', { name: '3–5 h' }).tap();
    await field('while walking').getByRole('button', { name: 'Sometimes' }).tap();
    await field('Experimenter notes').locator('textarea').fill('Playwright e2e walkthrough (simulated sensor)');
    await this.tapBtn('Continue');
    await expect(this.heading('Motion sensors')).toBeVisible();
    await expect(p.getByText('SIMULATED (desktop testing)')).toBeVisible();
  }

  async calibrate() {
    const p = this.page;
    await p.getByRole('button', { name: /^Calibrate/ }).tap();
    await this.tapBtn('Start (10 s)');
    await expect(this.heading('Stand still · tap the dots')).toBeVisible();
    for (let i = 0; i < 4; i++) {
      await H.pause(p, 1500);
      await H.tapEl(p, p.locator('.calib-dot'));
    }
    await this.btn("I'm walking — start").tap({ timeout: 15_000 });
    await expect(this.heading('Keep walking…')).toBeVisible();
    await expect(this.heading('Calibration result')).toBeVisible({ timeout: 20_000 });
    await expect(p.locator('.banner-ok')).toBeVisible();
    await this.tapBtn('Use these thresholds');
    await expect(this.heading('Motion sensors')).toBeVisible();
    await expect(p.locator('.kv dd').last()).toHaveText('yes');
  }

  /** The sensor screen comes first in a new session and after every resume. */
  async continueFromSensors() {
    await expect(this.heading('Motion sensors')).toBeVisible();
    await this.page.getByRole('button', { name: /^Continue/ }).tap();
  }

  async practice() {
    this.block = -1;
    this.seqBase = 0;
    for (const [layout, title] of [['standard', 'Standard layout'], ['walking', 'WalkMode layout']]) {
      this.practiceLayout = layout;
      await expect(this.heading(`Practice: ${title}`)).toBeVisible();
      await this.tapBtn('Start practice');
      for (const task of TASKS) await this.segment(task, PRACTICE[task]);
    }
    await expect(this.heading('Practice complete')).toBeVisible();
    await this.tapBtn('Start the study');
  }

  async runBlock(i) {
    const p = this.page;
    this.block = i;
    this.cond = ORDER[i];
    for (;;) {
      const walking = this.cond.endsWith('WALK');
      await expect(this.heading(walking ? 'Walk the route' : 'Stand still')).toBeVisible();
      await expect(p.getByText(`Block ${i + 1} of 4`)).toBeVisible();
      await expect(p.locator('.cond-badge')).toHaveText(COND_TEXT[this.cond]);
      if (walking) await H.pause(p, 2000); // the participant starts walking, then taps Start
      await this.tapBtn('Start block');
      this.seqBase = 0;
      let r = 'done';
      for (const task of TASKS) {
        r = await this.segment(task, TRIALS[task]);
        if (r !== 'done') break;
      }
      if (r === 'done') break;
      this.attempts.set(i, this.attempt + 1);
      if (r === 'reload') await this.continueFromSensors();
    }
    await this.tlxScreen(i);
  }

  async tlxScreen(i, { reloadAfter = null } = {}) {
    const p = this.page;
    await expect(this.heading(`Block ${i + 1} of 4 done`)).toBeVisible();
    const values = tlxValues(i);
    if (i === 0 && this.chromium) {
      // A vertical swipe that starts on a slider scrolls the page and must not answer it.
      const s0 = p.locator('.tlx-scale').first();
      const b = await s0.boundingBox();
      await H.touchDrag(p, b.x + b.width * 0.3, b.y + b.height / 2, 120);
      await H.settleScroll(p, p.locator('#view'));
      await expect(s0).toHaveClass(/unset/);
      expect(await p.locator('#view').evaluate((v) => v.scrollTop)).toBeGreaterThan(0);
    }
    if (i === 2) {
      // Reload half-way through this questionnaire: the finished block must survive.
      await this.fillTlx(values, 3);
      await H.reloadApp(p);
      await this.continueFromSensors();
      await expect(this.heading(`Block ${i + 1} of 4 done`)).toBeVisible();
      await expect(p.locator('.tlx-scale.unset')).toHaveCount(6);
    }
    await this.fillTlx(values, 6);
    this.tlx[i] = values;
    await this.tapBtn('Continue');
    if (i < 3 && i !== 2) {
      await expect(this.heading('Short break')).toBeVisible();
      await this.tapBtn('Continue');
    }
  }

  async fillTlx(values, n) {
    const p = this.page;
    const scales = p.locator('.tlx-scale');
    await expect(scales).toHaveCount(6);
    for (let k = 0; k < n; k++) {
      await expect(this.btn('Continue')).toBeDisabled();
      const s = scales.nth(k);
      await s.scrollIntoViewIfNeeded();
      await H.pause(p, 150);
      const input = s.locator('input');
      const b = await input.boundingBox();
      await H.tapPoint(p, b.x + (b.width * values[k]) / 100, b.y + b.height / 2);
      await expect(input).toHaveValue(String(values[k]));
      await expect(s).not.toHaveClass(/unset/);
    }
    if (n === 6) await expect(this.btn('Continue')).toBeEnabled();
  }

  async survey() {
    const p = this.page;
    await expect(this.heading('Last questions')).toBeVisible();
    const field = (t) => p.locator('.field', { hasText: t });
    await expect(this.btn('Finish')).toBeDisabled();
    await field('While STANDING').getByRole('button', { name: 'No preference' }).tap();
    await field('While WALKING').getByRole('button', { name: 'WalkMode' }).tap();
    await field('Overall, which').getByRole('button', { name: 'WalkMode' }).tap();
    const likert = { noticed: ['I noticed', 6], disruptive: ['was disruptive', 2], easierWalking: ['easier to tap', 6], detectionAccurate: ['correctly recognized', 5], wouldUse: ['turn WalkMode on', 5] };
    for (const [text, v] of Object.values(likert)) {
      await expect(this.btn('Finish')).toBeDisabled();
      await field(text).getByRole('button', { name: String(v), exact: true }).tap();
    }
    await field('What did you like').locator('textarea').fill('Bigger buttons while walking.');
    await field('What did you dislike').locator('textarea').fill('Nothing (automated test).');
    await field('Any other comments').locator('textarea').fill('e2e');
    await this.tapBtn('Finish');
    await expect(this.heading('Thank you!')).toBeVisible();
    return likert;
  }

  // ------------------------------------------------------------ tasks

  /** Run one task segment from its intro screen. Returns 'done', 'restart' or 'reload'. */
  async segment(task, count) {
    const p = this.page;
    await expect(p.locator('.center-screen h1')).toHaveText({ grid: 'App launcher', list: 'Contacts', nav: 'Settings' }[task], { timeout: 15_000 });
    await this.tapBtn('Start');
    for (let t = 0; t < count; t++) {
      await expect(p.locator('.prompt-progress')).toHaveText(`${t + 1} / ${count}`);
      // The runner starts the trial clock two frames after the prompt appears; taps before that
      // belong to no trial. Wait for it, plus a (still superhuman) 150 ms reaction time.
      await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(r)))));
      await H.pause(p, 150);
      this.seq = this.seqBase + t;
      await this.checkMode(task, t);
      const kinds = plan(this.block, this.attempt, task, t);
      if (kinds.includes('restart')) {
        const b = p.getByRole('button', { name: 'Restart block' });
        await H.tapEl(p, b);
        await expect(p.getByRole('button', { name: 'Tap again to restart' })).toBeVisible();
        await H.tapEl(p, p.getByRole('button', { name: 'Tap again to restart' }));
        return 'restart';
      }
      if (kinds.includes('reload')) {
        await H.reloadApp(p);
        return 'reload';
      }
      await this[`${task}Trial`](kinds);
    }
    this.seqBase += count;
    await expect(p.locator('.task-screen')).toHaveCount(0);
    return 'done';
  }

  async checkMode(task, t) {
    const want = this.block === -1 ? this.practiceLayout : this.cond === 'WM-WALK' ? 'walking' : 'standard';
    const mode = await this.mode();
    this.trialModes.push({ block: this.block, attempt: this.attempt, task, trial: t, cond: this.cond, mode, want });
    expect(mode, `layout at start of ${task} trial ${t} in block ${this.block} (${this.cond ?? 'practice'})`).toBe(want);
  }

  async shot(name) {
    const mode = await this.mode();
    let label = null;
    if (this.cond === 'WM-WALK' && mode === 'walking') label = 'walking';
    else if (this.cond === 'STD-STAND' && mode === 'standard') label = 'standard';
    if (!label) return;
    await H.pause(this.page, 450); // let transitions, ripples and flashes finish
    const file = `${name}-${label}.png`;
    await this.page.screenshot({ path: path.join(this.shotsDir, file) });
    if (SAVE_REPORT_SHOTS && this.info.project.name === 'webkit-iphone14') {
      fs.mkdirSync(path.join(ROOT, 'report', 'screenshots'), { recursive: true });
      fs.copyFileSync(path.join(this.shotsDir, file), path.join(ROOT, 'report', 'screenshots', file));
    }
  }

  /** First fully visible element matching `sel` inside `scroller` whose data-target isn't `not`. */
  visibleTarget(sel, scrollerSel, not, { lowerHalf = false } = {}) {
    return this.page.evaluate(([s, sc, n, lower]) => {
      const box = document.querySelector(sc).getBoundingClientRect();
      const top = lower ? box.top + box.height / 2 : box.top + 30;
      for (const el of document.querySelectorAll(s)) {
        const r = el.getBoundingClientRect();
        if (r.top >= top && r.bottom <= box.bottom - 4 && el.dataset.target !== n) return el.dataset.target;
      }
      return null;
    }, [sel, scrollerSel, not, lowerHalf]);
  }

  /** A point in the gap between two neighbouring visible targets that hits no target. */
  async gapPoint(sel, scrollerSel, axis) {
    const pt = await this.page.evaluate(([s, sc, ax]) => {
      const box = document.querySelector(sc).getBoundingClientRect();
      const els = [...document.querySelectorAll(s)].map((e) => e.getBoundingClientRect())
        .filter((r) => r.top >= box.top + 30 && r.bottom <= box.bottom - 4);
      for (let i = 0; i + 1 < els.length; i++) {
        const a = els[i], b = els[i + 1];
        let x, y;
        if (ax === 'x') {
          if (Math.abs(a.top - b.top) > 1 || b.left - a.right < 4) continue;
          x = (a.right + b.left) / 2; y = a.top + a.width / 2; // icon centre height
        } else {
          if (b.top - a.bottom < 4) continue;
          x = a.left + a.width * 0.3; y = (a.bottom + b.top) / 2;
        }
        const hit = document.elementFromPoint(Math.round(x), Math.round(y));
        if (hit && !hit.closest('[data-target]')) return { x, y, gap: ax === 'x' ? b.left - a.right : b.top - a.bottom };
      }
      return null;
    }, [sel, scrollerSel, axis]);
    expect(pt, `a gap between ${sel}`).not.toBeNull();
    return pt;
  }

  async gridTrial(kinds) {
    const p = this.page;
    const name = (await p.locator('.prompt-text b').textContent()).trim();
    const area = p.locator('.task-area');
    const right = p.locator(`.app-tile[aria-label="${name}"]`);
    if (kinds.includes('shot')) {
      if (this.cond === 'WM-WALK') {
        const fit = await area.evaluate((a) => ({ scrollH: a.scrollHeight, clientH: a.clientHeight }));
        this.gridFit.push({ attempt: this.attempt, ...fit, fits: fit.scrollH <= fit.clientH + 1 });
      }
      await this.shot('grid');
    }
    if (kinds.includes('chrome')) {
      await H.tapEl(p, p.locator('.appbar-title'));
      this.exp('chrome');
      await H.pause(p, 200);
    }
    if (kinds.includes('gap')) {
      const g = await this.gapPoint('.app-tile', '.task-area', 'x');
      await H.tapPoint(p, g.x, g.y);
      this.exp('miss');
      await H.pause(p, 250);
    }
    if (kinds.includes('wrong')) {
      const id = await this.visibleTarget('.app-tile', '.task-area', `app-${name.toLowerCase()}`);
      await H.tapEl(p, p.locator(`[data-target="${id}"] .app-icon`));
      this.exp('selection_error');
      await H.pause(p, 350);
    }
    if (kinds.includes('skip')) {
      await H.tapEl(p, this.btn('Skip trial'));
      this.exp('chrome');
      return;
    }
    await H.scrollIntoViewByTouch(p, right, area);
    await H.tapEl(p, right.locator('.app-icon'));
    this.exp('hit');
  }

  async listTrial(kinds) {
    const p = this.page;
    const name = (await p.locator('.prompt-text b').textContent()).trim();
    const area = p.locator('.task-area');
    const right = p.locator(`[data-target="c-${H.slug(name)}"]`);
    if (kinds.includes('shot')) await this.shot('list');
    if (kinds.includes('scroll')) {
      // A drag that starts on a contact scrolls the list; it is not a tap on that contact.
      const id = await this.visibleTarget('.contact-row', '.task-area', null, { lowerHalf: true });
      const b = await p.locator(`[data-target="${id}"]`).boundingBox();
      await H.touchDrag(p, b.x + b.width / 2, b.y + b.height / 2, 140);
      await H.settleScroll(p, area);
      expect(await area.evaluate((a) => a.scrollTop)).toBeGreaterThan(40);
    }
    if (kinds.includes('header')) {
      const hdr = await p.evaluate(() => {
        const box = document.querySelector('.task-area').getBoundingClientRect();
        for (const el of document.querySelectorAll('.contact-section')) {
          const r = el.getBoundingClientRect();
          if (r.top >= box.top && r.bottom <= box.bottom) {
            const x = r.left + r.width / 2, y = r.top + r.height / 2;
            if (!document.elementFromPoint(Math.round(x), Math.round(y))?.closest('[data-target]')) return { x, y };
          }
        }
        return null;
      });
      expect(hdr).not.toBeNull();
      await H.tapPoint(p, hdr.x, hdr.y);
      this.exp('miss');
      await H.pause(p, 250);
    }
    if (kinds.includes('wrong')) {
      const id = await this.visibleTarget('.contact-row', '.task-area', `c-${H.slug(name)}`);
      await H.tapEl(p, p.locator(`[data-target="${id}"]`));
      this.exp('selection_error');
      await H.pause(p, 350);
    }
    if (kinds.includes('gap')) {
      const g = await this.gapPoint('.contact-row', '.task-area', 'y');
      await H.tapPoint(p, g.x, g.y);
      this.exp('miss');
      await H.pause(p, 250);
    }
    await H.scrollIntoViewByTouch(p, right, area, { topInset: 30 }); // clear of the sticky letter header
    await H.tapEl(p, right);
    this.exp('hit');
  }

  async navTrial(kinds) {
    const p = this.page;
    const catName = (await p.locator('.prompt-text span').first().textContent()).replace(/\s*›\s*$/, '');
    const item = (await p.locator('.prompt-text b').textContent()).trim();
    const settings = p.locator('.settings');
    const catRow = (n) => p.locator('button.set-row').filter({ has: p.getByText(n, { exact: true }) });
    const title = p.locator('.settings-title');
    if (kinds.includes('shot')) await this.shot('nav');
    if (kinds.includes('hold')) await this.holdFingerDuringSwitch();
    if (kinds.includes('gap')) {
      const g = await this.gapPoint('button.set-row', '.settings', 'y');
      await H.tapPoint(p, g.x, g.y);
      this.exp('miss');
      await H.pause(p, 250);
    }
    if (kinds.includes('wrong-cat')) {
      const wrongId = await this.visibleTarget('button.set-row', '.settings', await catRow(catName).getAttribute('data-target'));
      const wrong = p.locator(`[data-target="${wrongId}"]`);
      const wrongName = (await wrong.textContent()).trim();
      await H.tapEl(p, wrong);
      this.exp('selection_error');
      await expect(title).toHaveText(wrongName);
      await H.pause(p, 300);
      await H.tapEl(p, p.locator('.back-btn'));
      this.exp('hit'); // on a wrong page the back button is the right target
      await expect(title).toHaveText('Settings');
      await H.pause(p, 300);
    }
    await H.scrollIntoViewByTouch(p, catRow(catName), settings);
    await H.tapEl(p, catRow(catName));
    this.exp('hit');
    await expect(title).toHaveText(catName);
    if (kinds.includes('shot')) await this.shot('nav-toggles');
    const sw = p.locator(`button.switch[aria-label="${item}"]`);
    if (kinds.includes('label')) {
      const label = p.locator('.toggle-row', { has: sw }).locator('.set-label');
      await H.scrollIntoViewByTouch(p, label, settings);
      const hit = await (async () => { const b = await label.boundingBox(); return H.hitTest(p, b.x + 10, b.y + b.height / 2); })();
      expect(hit.target).toBeNull();
      await H.tapEl(p, label, 0.05);
      this.exp('miss');
      await H.pause(p, 250);
    }
    if (kinds.includes('wrong-toggle')) {
      const id = await this.visibleTarget('button.switch', '.settings', await sw.getAttribute('data-target'));
      const other = p.locator(`[data-target="${id}"]`);
      const before = await other.getAttribute('aria-checked');
      await H.tapEl(p, other);
      this.exp('selection_error');
      await expect(other).toHaveAttribute('aria-checked', before === 'true' ? 'false' : 'true');
      await H.pause(p, 300);
    }
    await H.scrollIntoViewByTouch(p, sw, settings);
    await H.tapEl(p, sw);
    this.exp('hit');
  }

  /**
   * In a WalkMode + Walking block: put a finger on a target, stop walking, and check that the
   * layout waits until the finger has been up for 700 ms before shrinking. Then walk again.
   */
  async holdFingerDuringSwitch() {
    const p = this.page;
    await H.waitForMode(p, 'walking');
    const id = await this.visibleTarget('button.set-row', '.settings', null);
    const b = await p.locator(`[data-target="${id}"]`).boundingBox();
    const lift = await H.fingerDown(p, b.x + b.width / 2, b.y + b.height / 2);
    await p.evaluate(() => window.walkmode.motion.setSimWalking(false));
    await expect.poll(() => p.evaluate(() => window.walkmode.motion.state), { timeout: 12_000 }).toBe('stationary');
    await H.pause(p, 1500);
    expect(await this.mode(), 'layout must not change while a finger is down').toBe('walking');
    expect(await p.evaluate(() => window.walkmode.adapter.pending?.mode)).toBe('standard');
    await lift();
    const lifted = Date.now();
    await H.pause(p, 350);
    expect(await this.mode(), 'layout must not change within 700 ms of the finger lifting').toBe('walking');
    await H.waitForMode(p, 'standard', 3000);
    this.holdResult = { switchedAfterLiftMs: Date.now() - lifted };
    expect(this.holdResult.switchedAfterLiftMs).toBeGreaterThanOrEqual(650);
    await p.evaluate(() => window.walkmode.motion.setSimWalking(true));
    await H.waitForMode(p, 'walking', 10_000);
    await H.pause(p, 300);
  }

  // ------------------------------------------------------------ export

  async exportFiles() {
    const p = this.page;
    const out = {};
    for (const [label, key] of [['Download JSON (complete data)', 'json'], ['Trials CSV', 'trials'], ['Taps CSV', 'taps']]) {
      const [dl] = await Promise.all([p.waitForEvent('download'), p.getByRole('button', { name: label }).tap()]);
      const file = this.info.outputPath('export', dl.suggestedFilename());
      await dl.saveAs(file);
      out[key] = file;
    }
    await expect(p.getByText(/^Downloaded walkmode_P99_\d{8}-\d{4}_taps\.csv$/)).toBeVisible();
    return out;
  }
}

test('full P99 study session with touch input', async ({ page, context }, testInfo) => {
  const w = new Walkthrough(page, testInfo);
  const issues = H.watchConsole(page);
  await H.addProbes(context);
  await page.waitForTimeout(testInfo.parallelIndex * 1500); // stagger the first loads (see helpers.mjs)
  page.on('dialog', (d) => { w.dialogs.push(d.type()); d.accept().catch(() => {}); });

  await test.step('setup', () => w.setup());
  await test.step('calibration (simulated sensor)', () => w.calibrate());
  await test.step('practice', async () => { await w.continueFromSensors(); await w.practice(); });
  for (let i = 0; i < 4; i++) await test.step(`block ${i + 1}: ${ORDER[i]}`, () => w.runBlock(i));
  let likert;
  await test.step('final survey', async () => { likert = await w.survey(); });
  let files;
  await test.step('export', async () => { files = await w.exportFiles(); });

  const s = JSON.parse(fs.readFileSync(files.json, 'utf8'));
  const probe = await H.readProbe(page);

  await test.step('exported session is complete', () => {
    expect(s.schema).toBe('walkmode-session/1');
    expect(s.participantId).toBe(PID);
    expect(s.status).toBe('complete');
    expect(s.stage).toBe('done');
    expect(s.orderRow).toBe(2);
    expect(s.order).toEqual(ORDER);
    expect(s.sensor.source).toBe('sim');
    expect(s.calibration?.ok).toBe(true);
    expect(s.blocks.map((b) => b.condition.code)).toEqual(ORDER);
    expect(s.blocks.map((b) => b.index)).toEqual([0, 1, 2, 3]);
    expect(s.abortedBlocks.map((b) => [b.index, b.reason])).toEqual([[0, 'restart'], [1, 'resumed']]);
    expect(s.currentBlock).toBeNull();
    expect(s.practice.trials).toHaveLength(8);
    for (const [i, b] of s.blocks.entries()) {
      expect(b.trials.map((t) => t.task)).toEqual(TASKS.flatMap((t) => Array(TRIALS[t]).fill(t)));
      expect(b.trials.map((t) => t.seq)).toEqual([...Array(21).keys()]);
      expect(b.tlxPending).toBeUndefined();
      const vals = tlxValues(i);
      expect(b.tlx).toMatchObject({ mental: vals[0], physical: vals[1], temporal: vals[2], performance: vals[3], effort: vals[4], frustration: vals[5] });
      const outcomes = b.trials.map((t) => t.outcome);
      expect(outcomes.filter((o) => o !== 'success')).toEqual(i === 2 ? ['skipped'] : []);
    }
    expect(s.blocks[2].trials[4].outcome).toBe('skipped');
    expect(s.preference).toMatchObject({ standing: 'none', walking: 'walkmode', overall: 'walkmode' });
    expect(s.preference.likert).toEqual(Object.fromEntries(Object.entries(likert).map(([k, [, v]]) => [k, v])));
    expect(s.demographics).toMatchObject({ ageRange: '25-34', handedness: 'right', phoneOS: 'ios', phoneHours: '3-5', walkUseFreq: 'sometimes', gender: 'test' });
  });

  await test.step('taps are classified as intended', () => {
    const check = (label, taps, key) => {
      expect(taps.map((t) => [t.seq, t.cls]), `${label} taps (seq, class)`).toEqual(w.expected.get(key));
    };
    check('practice', s.practice.taps, '-1#0');
    for (const [i, b] of s.blocks.entries()) {
      check(`block ${i + 1}`, b.taps, `${i}#${w.attempts.get(i) || 0}`);
      expect(b.taps.every((t) => t.block === i)).toBe(true);
      for (const tr of b.trials) {
        const mine = b.taps.filter((t) => t.seq === tr.seq);
        expect(tr.selectionErrors).toBe(mine.filter((t) => t.cls === 'selection_error').length);
        expect(tr.misses).toBe(mine.filter((t) => t.cls === 'miss').length);
        expect(tr.taps).toBe(mine.filter((t) => t.cls !== 'chrome' && t.cls !== 'ignored').length);
      }
    }
  });

  await test.step('walking layout only in WalkMode + Walking blocks, never under a finger', () => {
    for (const b of s.blocks) {
      const code = b.condition.code;
      const toWalking = b.modeTimeline.filter((m) => m.to === 'walking');
      const detectorWalked = b.detectorTimeline.some((d) => d.state === 'walking');
      if (code === 'WM-WALK') {
        expect(toWalking.length + (b.modeTimeline[0].mode === 'walking' ? 1 : 0)).toBeGreaterThan(0);
        expect(b.trials.filter((t) => t.modeAtStart !== 'walking'), 'WM-WALK trials that started in the standard layout').toEqual([]);
        expect(b.trials.filter((t) => t.task === 'grid').every((t) => t.layout.target === 64 && t.layout.cols === 4)).toBe(true);
      } else {
        expect(toWalking, `${code}: no switch to walking`).toEqual([]);
        expect(b.modeTimeline[0].mode).toBe('standard');
        expect(b.trials.every((t) => t.modeAtStart === 'standard' && t.modeAtEnd === 'standard' && t.layout.target === 40)).toBe(true);
        expect(b.taps.every((t) => t.mode === 'standard')).toBe(true);
      }
      if (code === 'STD-WALK') expect(detectorWalked, 'STD-WALK: the detector did see walking').toBe(true);
      if (code.endsWith('STAND')) expect(detectorWalked, `${code}: no walking detected while standing`).toBe(false);
    }
    expect(w.holdResult, 'held-finger check ran').toBeTruthy();
    expect(probe.mutations.length).toBeGreaterThan(0);
    const underFinger = probe.mutations.filter((m) => m.down > 0);
    expect(underFinger, 'layout changed while a finger was down').toEqual([]);
    const early = probe.changes.filter((c) => c.reason === 'detector' && c.sinceUp < 690);
    expect(early, 'detector-driven change within 700 ms of a touch').toEqual([]);
  });

  await test.step('walking-mode app grid fits the screen', () => {
    expect(w.gridFit.length).toBeGreaterThan(0);
    const wmGrid = s.blocks[1].trials.filter((t) => t.task === 'grid');
    if (w.iphone14) {
      expect(w.gridFit.every((g) => g.fits), JSON.stringify(w.gridFit)).toBe(true);
      expect(wmGrid.every((t) => t.extra.gridOverflow === false)).toBe(true);
    } else {
      testInfo.annotations.push({ type: 'grid', description: `small screen walking grid: ${JSON.stringify(w.gridFit)}` });
    }
  });

  await test.step('reload resumes without losing finished blocks', () => {
    // Mid-block reload (block 2) and TLX reload (block 3) both happened above; the export has every
    // finished block once, block 2 restarted with fresh stimuli, and block 3 kept its trials.
    expect(probe.loads).toBeGreaterThanOrEqual(3); // more if a load hit a dev-server connection reset
    expect(w.dialogs.filter((d) => d === 'beforeunload').length).toBeGreaterThan(0);
    const aborted = s.abortedBlocks.find((b) => b.reason === 'resumed');
    expect(aborted.index).toBe(1);
    expect(aborted.trials.length).toBe(12); // grid 10 + list 2 finished before the reload
    const firstTarget = (b) => b.trials[0].target;
    expect(firstTarget(aborted) === firstTarget(s.blocks[1]) && aborted.trials[1].target === s.blocks[1].trials[1].target).toBe(false);
  });

  await test.step('analysis/analyze.py accepts the export', () => {
    const py = process.env.PYTHON || (fs.existsSync(path.join(ROOT, '.venv/bin/python')) ? path.join(ROOT, '.venv/bin/python') : 'python3');
    const deps = spawnSync(py, ['-c', 'import numpy, pandas, scipy, matplotlib'], { encoding: 'utf8' });
    if (deps.status !== 0) {
      testInfo.annotations.push({ type: 'warning', description: `analysis skipped: ${py} lacks numpy/pandas/scipy/matplotlib (pip install -r analysis/requirements.txt)` });
      return;
    }
    const out = testInfo.outputPath('analysis', 'output');
    const rep = testInfo.outputPath('analysis', 'report');
    const r = spawnSync(py, ['analysis/analyze.py', '--data', files.json, '--out', out, '--report-dir', rep], { cwd: ROOT, encoding: 'utf8' });
    fs.writeFileSync(testInfo.outputPath('analysis', 'log.txt'), `${r.stdout}\n--- stderr ---\n${r.stderr}`);
    expect(r.status, r.stderr.slice(-3000)).toBe(0);
    expect(fs.existsSync(path.join(out, 'summary.md'))).toBe(true);
    expect(fs.existsSync(path.join(rep, 'numbers.tex'))).toBe(true);
  });

  await test.step('Sessions page lists the finished session', async () => {
    await page.getByRole('link', { name: 'Back to home' }).tap();
    await expect(page.getByRole('link', { name: /Resume/ })).toHaveCount(0);
    await page.getByRole('link', { name: /Sessions & export/ }).tap();
    const card = page.locator('.card', { hasText: `${PID} · complete` });
    await expect(card).toBeVisible();
    await expect(card.locator('tbody tr')).toHaveCount(5);
    await expect(card.getByRole('link', { name: /Resume/ })).toHaveCount(0);
  });

  await test.step('reopening a finished session shows its export page', async () => {
    await H.openApp(page, `/?sim=1#/study/resume/${s.sessionId}`);
    await expect(w.heading('Thank you!')).toBeVisible();
    await expect(page.locator('.card', { hasText: `${PID} · complete` })).toBeVisible();
  });

  fs.writeFileSync(testInfo.outputPath('walkthrough.json'), JSON.stringify({
    project: testInfo.project.name, expected: Object.fromEntries(w.expected), trialModes: w.trialModes,
    gridFit: w.gridFit, hold: w.holdResult, dialogs: w.dialogs, probe, warnings: issues.warnings, infra: issues.infra,
  }, null, 1));
  if (issues.infra.length) testInfo.annotations.push({ type: 'dev-server', description: `${issues.infra.length} connection resets (retried)` });
  expect(issues.errors, 'console errors').toEqual([]);
});
