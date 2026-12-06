// Sensor monitor: live plot of the dynamic acceleration, σ and thresholds, plus tuning controls.

import { CONFIG } from './config.js';
import { h, clear } from './util.js';

const SPAN_S = 10;
const SOURCE_LABEL = { device: 'Phone sensor', sim: 'Simulated', none: 'No data yet' };

export function renderMonitor(view, { motion }) {
  clear(view);
  const canvas = h('canvas', { class: 'monitor-canvas' });
  const state = h('div', { class: 'big-state' });
  const kv = h('dl', { class: 'kv' });
  const pts = []; // {t, d, sigma, walking}

  const th = motion.thresholds;
  const secs = (v) => `${Number(v).toFixed(1)}\u00a0s`;
  const sliders = {
    enterSigma: slider('Walk threshold', 0.1, 3, 0.05, th.enterSigma, (v) => motion.setThresholds({ enterSigma: v })),
    exitSigma: slider('Stop threshold', 0.05, 2, 0.05, th.exitSigma, (v) => motion.setThresholds({ exitSigma: v })),
    enterHoldSec: slider('Turn-on delay', 0, 3, 0.1, th.enterHoldSec, (v) => motion.setThresholds({ enterHoldSec: v }), secs),
    exitHoldSec: slider('Turn-off delay', 0, 5, 0.1, th.exitHoldSec, (v) => motion.setThresholds({ exitHoldSec: v }), secs),
  };
  const saved = h('span', { class: 'small' });
  const d = CONFIG.detector;

  const simRow = h('div', { class: 'row' });
  const drawSim = () => {
    // filter: the DOM's own append() would print a null as the text "null"
    clear(simRow).append(...[
      motion.needsPermission() && motion.permission !== 'granted'
        ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => motion.requestPermission() }, 'Enable motion sensors') : null,
      h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { motion.enableSim(!motion.sim.enabled); drawSim(); } },
        motion.sim.enabled ? 'Stop simulation' : 'Simulate'),
      motion.sim.enabled ? h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { motion.toggleSimWalking(); drawSim(); } },
        motion.sim.walking ? 'Sim: walking (W)' : 'Sim: still (W)') : null,
    ].filter(Boolean));
  };
  drawSim();

  view.append(h('div', { class: 'page' },
    h('h1', {}, 'Sensor monitor'),
    h('p', { class: 'lead' }, 'Walk and stand with the phone to see how the detector responds. Shaded = detected walking.'),
    state, canvas,
    h('div', { class: 'card' }, kv),
    h('div', { class: 'card stack' },
      h('strong', {}, 'Sensitivity'),
      ...Object.values(sliders).map((s) => s.el),
      h('div', { class: 'row' },
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => { motion.setThresholds(motion.thresholds, true); saved.textContent = 'Saved on this device.'; } }, 'Save on this device'),
        h('button', { class: 'btn btn-sm', type: 'button', onclick: () => {
          motion.resetThresholds();
          for (const [k, s] of Object.entries(sliders)) s.set(motion.thresholds[k]);
          saved.textContent = 'Reset to defaults.';
        } }, 'Reset'),
        saved),
      h('p', { class: 'small' }, 'Walk threshold: how much movement counts as walking. Lower it if walking isn’t detected; raise it if the layout switches while you stand. ' +
        'Stop threshold: how little movement counts as standing still. ' +
        'Turn-on / Turn-off delay: how long walking or stillness must last before the layout switches. ' +
        'Recognising steps adds about 1–1.5 s. Shorter delays switch faster; longer ones ride out brief stops.'),
      h('p', { class: 'small' }, `Defaults: walk ${d.enterSigma}, stop ${d.exitSigma}, turn-on ${d.enterHoldSec}\u00a0s, turn-off ${d.exitHoldSec}\u00a0s. ` +
        "A study session's calibration replaces the two thresholds for that participant; the delays saved here apply to every session on this phone.")),
    h('div', { class: 'card stack' }, h('strong', {}, 'Source'), simRow)));

  const offSample = motion.on('sample', (s) => {
    pts.push({ t: s.t, d: s.d, sigma: s.f.sigma, walking: s.state === 'walking' });
    const cut = s.t - SPAN_S;
    while (pts.length && pts[0].t < cut) pts.shift();
  });
  const offStatus = motion.on('status', drawSim);

  let raf;
  let lastKv = 0;
  const draw = (ts) => {
    raf = requestAnimationFrame(draw);
    const f = motion.features;
    state.textContent = motion.state === 'walking' ? 'Walking' : 'Stationary';
    state.className = `big-state ${motion.state === 'walking' ? 'walking' : ''}`;
    if (ts - lastKv > 250) {
      lastKv = ts;
      const st = motion.status();
      const p = motion.detector.p;
      // Below the stop threshold the detector ignores step rhythm (the "steps" are hand tremor), so don't show it.
      const moving = f.sigma >= p.exitSigma;
      clear(kv).append(
        h('dt', {}, 'Source'), h('dd', {}, `${SOURCE_LABEL[st.source] ?? st.source} · ${st.rateHz} readings/s`),
        h('dt', {}, 'Movement'), h('dd', {}, f.sigma.toFixed(2)),
        h('dt', {}, 'Step rate'), h('dd', {}, moving && f.cadence ? `${Math.round(f.cadence * 60)} steps/min` : '–'),
        h('dt', {}, 'Step rhythm'), h('dd', {}, moving && f.cv !== null ? (f.cv <= p.maxIntervalCV ? 'steady' : 'uneven') : '–'),
        h('dt', {}, `Steps in last ${p.windowSec}\u00a0s`), h('dd', {}, moving ? String(f.peaks) : '–'));
    }
    plot(canvas, pts, motion.thresholds);
  };
  raf = requestAnimationFrame(draw);

  return () => { cancelAnimationFrame(raf); offSample(); offStatus(); };
}

function slider(label, min, max, step, value, onChange, fmt = (v) => Number(v).toFixed(2)) {
  const out = h('span', { style: { fontVariantNumeric: 'tabular-nums' } }, fmt(value));
  const input = h('input', {
    type: 'range', min, max, step, value,
    oninput: (e) => { const v = Number(e.target.value); out.textContent = fmt(v); onChange(v); },
  });
  return {
    el: h('label', { class: 'slider-row' }, h('span', {}, label), input, out),
    set: (v) => { input.value = v; out.textContent = fmt(v); },
  };
}

function plot(canvas, pts, th) {
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const hgt = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(hgt * dpr); }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, hgt);
  if (pts.length < 2) return;
  const css = getComputedStyle(document.documentElement);
  const col = (n) => css.getPropertyValue(n).trim();
  const t1 = pts[pts.length - 1].t;
  const t0 = t1 - SPAN_S;
  const x = (t) => ((t - t0) / SPAN_S) * w;
  const range = 4; // ± m/s² for the dynamic signal
  const mid = hgt * 0.45;
  const yD = (d) => mid - (d / range) * (hgt * 0.4);
  const ySig = (s) => hgt - 6 - (s / 2) * (hgt * 0.35);

  // walking shading
  ctx.fillStyle = col('--walk-soft');
  let startT = null;
  for (const p of pts) {
    if (p.walking && startT === null) startT = p.t;
    if (!p.walking && startT !== null) { ctx.fillRect(x(startT), 0, x(p.t) - x(startT), hgt); startT = null; }
  }
  if (startT !== null) ctx.fillRect(x(startT), 0, w - x(startT), hgt);

  // zero line
  ctx.strokeStyle = col('--line');
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(0, mid); ctx.lineTo(w, mid); ctx.stroke();

  // dynamic acceleration
  ctx.strokeStyle = col('--muted');
  ctx.lineWidth = 1.2;
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(x(p.t), yD(p.d)) : ctx.moveTo(x(p.t), yD(p.d))));
  ctx.stroke();

  // thresholds
  ctx.setLineDash([4, 4]);
  for (const [v, c] of [[th.enterSigma, '--walk'], [th.exitSigma, '--warn']]) {
    ctx.strokeStyle = col(c);
    ctx.beginPath(); ctx.moveTo(0, ySig(v)); ctx.lineTo(w, ySig(v)); ctx.stroke();
  }
  ctx.setLineDash([]);

  // σ
  ctx.strokeStyle = col('--accent');
  ctx.lineWidth = 2;
  ctx.beginPath();
  pts.forEach((p, i) => (i ? ctx.lineTo(x(p.t), ySig(p.sigma)) : ctx.moveTo(x(p.t), ySig(p.sigma))));
  ctx.stroke();

  ctx.fillStyle = col('--muted');
  ctx.font = '11px system-ui, sans-serif';
  ctx.fillText('Phone shake', 6, 14);
  ctx.fillStyle = col('--accent');
  ctx.fillText('Movement · dashed: walk / stop thresholds', 6, ySig(2) - 4);
}
