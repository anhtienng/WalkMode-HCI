// Small DOM + storage helpers.

/** h('div', {class: 'x', onclick: fn}, child, 'text', [more]) → Element */
export function h(tag, attrs = {}, ...children) {
  const el = tag === 'svg' || attrs?.svg ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false || k === 'svg') continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k === 'html') el.innerHTML = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(el, c);
    else el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** A row of toggle buttons (one pressed at a time): segmented([[value, label], …], onChange, initial). */
export function segmented(options, onChange, initial = null) {
  let value = initial;
  const btns = options.map(([v, label]) => h('button', {
    type: 'button',
    'aria-pressed': String(v === value),
    onclick: () => {
      value = v;
      btns.forEach((b, i) => b.setAttribute('aria-pressed', String(options[i][0] === v)));
      onChange(v);
    },
  }, label));
  return h('div', { class: 'seg' }, btns);
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
export const now = () => performance.now();

export function uid(prefix = '') {
  const a = new Uint8Array(6);
  (globalThis.crypto || window.crypto).getRandomValues(a);
  return prefix + Array.from(a, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function fmtDateTime(ms) {
  const d = new Date(ms);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function fileStamp(ms) {
  return fmtDateTime(ms).replace(/[-: ]/g, '').replace(/^(\d{8})(\d{4})$/, '$1-$2');
}

export const store = {
  get(key, fallback = null) {
    try {
      const v = localStorage.getItem(key);
      return v === null ? fallback : JSON.parse(v);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (e) {
      console.warn('localStorage write failed', e);
      return false;
    }
  },
  remove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  },
};

export class Emitter {
  constructor() { this._h = new Map(); }
  on(type, fn) {
    if (!this._h.has(type)) this._h.set(type, new Set());
    this._h.get(type).add(fn);
    return () => this._h.get(type)?.delete(fn);
  }
  emit(type, payload) {
    for (const fn of this._h.get(type) || []) {
      try { fn(payload); } catch (e) { console.error(e); }
    }
  }
}

/**
 * Calls onUserScroll(el) for scrolling done by the user, but not for scroll events the app causes
 * itself: setting scrollTop (a new trial or page resetting to the top, the list keeping its anchor on
 * a layout change), or changing the content so the browser clamps scrollTop (a shorter page, a smaller
 * layout). Tasks ignore taps that land just after a scroll; an app change must not open that window.
 */
export function watchScroll(el, onUserScroll) {
  let muted = 0;
  const handler = () => { if (!muted) onUserScroll(el); };
  el.addEventListener('scroll', handler, { passive: true });
  /** Scroll events of the next two frames come from an app change. */
  const mute = () => {
    muted++;
    // Events from a change fire at the next rendering update, before its animation-frame callbacks;
    // a clamp found during that frame's layout fires one frame later.
    requestAnimationFrame(() => requestAnimationFrame(() => { muted--; }));
  };
  return {
    mute,
    setScrollTop(v) { mute(); el.scrollTop = v; },
    stop() { el.removeEventListener('scroll', handler); },
  };
}

export const isCoarsePointer = () => matchMedia('(pointer: coarse)').matches;
export const query = new URLSearchParams(location.search);
