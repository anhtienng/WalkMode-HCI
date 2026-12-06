// Touch input, probes and small utilities shared by the e2e specs.
//
// Taps are real touches (page.touchscreen.tap → touchstart/pointerdown … pointerup in both engines).
// Playwright has no touch-move API, so drags and held fingers differ per engine:
//   Chromium: real touch sequences through CDP Input.dispatchTouchEvent (the browser scrolls and
//             sends pointercancel itself, exactly as on Android).
//   WebKit:   the pointer events Safari would send for the same gesture are dispatched from script
//             (pointerdown → scroll → pointercancel; pointerdown … pointerup for a held finger).

import { expect } from '@playwright/test';

export const engine = (page) => page.context().browser().browserType().name();
export const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '');
export const pause = (page, ms) => page.waitForTimeout(ms);

// python3 -m http.server listens with a backlog of 5, so when several browsers load the app at the
// same moment it can reset connections and a module fails to load. That is the dev server, not the
// app: such resets are kept apart (`infra`) and the page load is retried by openApp()/reloadApp().
const isReset = (s) => /ERR_CONNECTION_RESET|ERR_EMPTY_RESPONSE|ERR_CONNECTION_REFUSED|ERR_SOCKET_NOT_CONNECTED/.test(s);

/** Collect console errors, uncaught exceptions and failed requests for a page. */
export function watchConsole(page) {
  const errors = [];
  const warnings = [];
  const infra = [];
  page.on('console', (m) => {
    if (m.type() === 'error') (isReset(m.text()) ? infra : errors).push(`console.error: ${m.text()}`);
    else if (m.type() === 'warning') warnings.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('requestfailed', (r) => {
    if (r.url().startsWith('blob:')) return;
    const msg = `requestfailed: ${r.url()} ${r.failure()?.errorText}`;
    (isReset(msg) ? infra : errors).push(msg);
  });
  page.on('response', (r) => { if (r.status() >= 400) errors.push(`HTTP ${r.status()}: ${r.url()}`); });
  return { errors, warnings, infra };
}

const booted = (page) => page.waitForFunction(
  () => !!window.walkmode && document.getElementById('view')?.childElementCount > 0, null, { timeout: 6000 },
).then(() => true, () => false);

/** page.goto, retried if the app did not boot (see isReset above). */
export async function openApp(page, url) {
  for (let i = 0; i < 4; i++) {
    if (i === 0) await page.goto(url); else await page.reload();
    if (await booted(page)) return;
  }
  throw new Error(`app did not boot at ${url}`);
}

/** page.reload, retried the same way. */
export async function reloadApp(page) {
  for (let i = 0; i < 4; i++) {
    await page.reload();
    if (await booted(page)) return;
  }
  throw new Error('app did not boot after reload');
}

/**
 * Records, across reloads (sessionStorage), every applied layout change with the number of
 * fingers down and the time since the last finger lifted, so the test can prove that the
 * layout never moves under a finger.
 */
export async function addProbes(context) {
  await context.addInitScript(() => {
    const KEY = '__wm_probe';
    let P;
    try { P = JSON.parse(sessionStorage.getItem(KEY)); } catch { P = null; }
    P = P || { loads: 0, changes: [], mutations: [] };
    P.loads++;
    const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(P)); } catch { /* ignore */ } };
    save();
    const down = new Set();
    let lastUp = -Infinity;
    addEventListener('pointerdown', (e) => down.add(e.pointerId), true);
    const up = (e) => { down.delete(e.pointerId); lastUp = performance.now(); };
    addEventListener('pointerup', up, true);
    addEventListener('pointercancel', up, true);
    const ctx = () => ({ down: down.size, sinceUp: Math.round(performance.now() - lastUp), load: P.loads, hash: location.hash });
    const observe = () => {
      if (!document.documentElement) return requestAnimationFrame(observe);
      new MutationObserver(() => {
        P.mutations.push({ mode: document.documentElement.dataset.mode, ...ctx() });
        save();
      }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-mode'] });
    };
    observe();
    const hook = setInterval(() => {
      const a = window.walkmode?.adapter;
      if (!a) return;
      clearInterval(hook);
      a.on('change', (ev) => {
        P.changes.push({ from: ev.from, to: ev.to, reason: ev.reason, deferredMs: ev.deferredMs, enabled: a.enabled, override: a.override, ...ctx() });
        save();
      });
    }, 10);
  });
}

export const readProbe = (page) => page.evaluate(() => JSON.parse(sessionStorage.getItem('__wm_probe')));

// ---------------------------------------------------------------- touch

export async function tapPoint(page, x, y) {
  await page.touchscreen.tap(Math.round(x), Math.round(y));
}

/** Tap a locator at a fraction of its box (default: centre) without Playwright's scroll-into-view. */
export async function tapEl(page, loc, fx = 0.5, fy = 0.5) {
  const b = await loc.boundingBox({ timeout: 10_000 });
  if (!b) throw new Error(`no box for ${loc}`);
  await tapPoint(page, b.x + b.width * fx, b.y + b.height * fy);
}

/** What a touch at (x, y) lands on, as the app's tap tracker would resolve it. */
export function hitTest(page, x, y) {
  return page.evaluate(([px, py]) => {
    const el = document.elementFromPoint(px, py);
    return {
      cls: el?.className?.baseVal ?? el?.className ?? null,
      target: el?.closest('[data-target]')?.dataset.target ?? null,
      chrome: !!el?.closest('[data-chrome]'),
    };
  }, [Math.round(x), Math.round(y)]);
}

/** Drag a finger vertically by dy px (dy > 0 scrolls the content down). Not a tap. */
export async function touchDrag(page, x, y, dy) {
  x = Math.round(x); y = Math.round(y);
  if (engine(page) === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    const steps = 12;
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    for (let i = 1; i <= steps; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: Math.round(y - (dy * i) / steps) }] });
      await page.waitForTimeout(16);
    }
    await page.waitForTimeout(80); // finger rests before lifting, so there is no fling
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await cdp.detach();
  } else {
    await page.evaluate(([px, py, d]) => {
      const el = document.elementFromPoint(px, py);
      let sc = el;
      while (sc && !(sc.scrollHeight > sc.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      const o = { bubbles: true, cancelable: true, composed: true, pointerId: 31, pointerType: 'touch', isPrimary: true, clientX: px, clientY: py };
      el.dispatchEvent(new PointerEvent('pointerdown', o));
      el.dispatchEvent(new PointerEvent('pointermove', { ...o, clientY: py - Math.sign(d) * 20 }));
      sc?.scrollBy(0, d);
      el.dispatchEvent(new PointerEvent('pointercancel', { ...o, clientY: py - Math.sign(d) * 20 }));
    }, [x, y, dy]);
  }
}

/** Put a finger down and keep it there; returns lift(). */
export async function fingerDown(page, x, y) {
  x = Math.round(x); y = Math.round(y);
  if (engine(page) === 'chromium') {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    return async () => {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
  }
  await page.evaluate(([px, py]) => {
    const o = { bubbles: true, cancelable: true, composed: true, pointerId: 32, pointerType: 'touch', isPrimary: true, clientX: px, clientY: py };
    window.__heldEl = document.elementFromPoint(px, py);
    window.__heldEl.dispatchEvent(new PointerEvent('pointerdown', o));
  }, [x, y]);
  return () => page.evaluate(([px, py]) => {
    const o = { bubbles: true, cancelable: true, composed: true, pointerId: 32, pointerType: 'touch', isPrimary: true, clientX: px, clientY: py };
    window.__heldEl.dispatchEvent(new PointerEvent('pointerup', o));
  }, [x, y]);
}

/** Wait until a scroll container stops moving, then past the app's 120 ms "touch stopped a scroll" window. */
export async function settleScroll(page, scroller) {
  let prev = null;
  for (let i = 0; i < 40; i++) {
    const st = await scroller.evaluate((el) => el.scrollTop);
    if (st === prev) break;
    prev = st;
    await page.waitForTimeout(60);
  }
  await page.waitForTimeout(220);
}

/** Scroll `scroller` with touch drags until `target` is fully visible below `topInset` px. */
export async function scrollIntoViewByTouch(page, target, scroller, { topInset = 0 } = {}) {
  for (let i = 0; i < 20; i++) {
    const [t, s] = await Promise.all([target.boundingBox({ timeout: 10_000 }), scroller.boundingBox({ timeout: 10_000 })]);
    const top = s.y + topInset + 4;
    const bottom = s.y + s.height - 4;
    if (t.y >= top && t.y + t.height <= bottom) return;
    let dy = t.y + t.height / 2 - (s.y + topInset + (s.height - topInset) / 2);
    dy = Math.max(-s.height * 0.55, Math.min(s.height * 0.55, dy));
    const y0 = dy > 0 ? s.y + s.height * 0.8 : s.y + s.height * 0.25;
    await touchDrag(page, s.x + s.width * 0.5, y0, dy);
    await settleScroll(page, scroller);
  }
  throw new Error(`could not scroll ${target} into view`);
}

export async function waitForMode(page, mode, timeout = 8000) {
  await expect(page.locator('html')).toHaveAttribute('data-mode', mode, { timeout });
}
