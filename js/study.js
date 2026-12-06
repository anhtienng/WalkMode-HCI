// Study flow: start (participant ID assigned automatically) → sensor check only if no motion data →
// 2 counterbalanced walking blocks, Standard and WalkMode (intro, countdown, CONFIG.studyTasks: the contacts list) → export.

import { CONFIG, CONDITIONS, IFACE_LABEL, MOBILITY_LABEL } from './config.js';
import { rowForParticipant, orderForRow, participantNumber } from './latin.js';
import { makeRng } from './rng.js';
import { h, clear, sleep } from './util.js';
import { keepAwake } from './motion.js';
import { createSession, saveSession, loadSession, listSessions, setCurrentSessionId, BlockLog } from './logger.js';
import { buildTaskScreen, runSegment } from './tasks/runner.js';
import { createGridTask } from './tasks/grid.js';
import { createListTask } from './tasks/list.js';
import { createNavTask } from './tasks/nav.js';
import { exportPanel } from './sessions.js';

export const TASKS = { grid: createGridTask, list: createListTask, nav: createNavTask };
const TASK_ORDER = CONFIG.studyTasks;
const TASK_INFO = {
  grid: { name: 'App launcher', how: 'Tap the app named at the top of the screen.' },
  list: { name: 'Contacts', how: 'Scroll the list and tap the contact named at the top.' },
  nav: { name: 'Settings', how: 'Open the named settings page, then switch the named setting ON or OFF. Use the back button if you enter the wrong page.' },
};

const condLabel = (c) => `${IFACE_LABEL[c.iface]} · ${MOBILITY_LABEL[c.mobility]}`;

export function renderStudy(view, ctx, params = {}) {
  const { motion, adapter } = ctx;
  let cancelled = false;
  let control = {};
  const disposers = new Set(); // cleanup for screens that hold timers/listeners
  let saveWarned = false;
  const save = (session) => {
    const ok = saveSession(session);
    if (!ok && !saveWarned) {
      saveWarned = true;
      document.body.append(h('div', {
        class: 'banner banner-err', 'data-chrome': true,
        style: { position: 'fixed', left: '8px', right: '8px', bottom: '8px', zIndex: 100 },
      }, 'Could not save to this phone (storage full?). Export now from Sessions, then delete old sessions.'));
    }
    return ok;
  };
  const guard = (e) => { e.preventDefault(); e.returnValue = ''; };

  document.body.classList.add('in-study');
  keepAwake(true);
  addEventListener('beforeunload', guard);

  // ---------- small screen helpers ----------
  const waitClick = (btn) => new Promise((r) => btn.addEventListener('click', () => r(), { once: true }));

  async function infoScreen({ title, body = [], button = 'Continue', extra = null }) {
    clear(view);
    const btn = h('button', { class: 'btn btn-primary btn-block', type: 'button' }, button);
    view.append(h('div', { class: 'page' }, h('h1', {}, title), [].concat(body).map((p) => (typeof p === 'string' ? h('p', { class: 'lead' }, p) : p)), extra, h('div', { style: { height: '12px' } }), btn));
    view.scrollTop = 0;
    await waitClick(btn);
  }

  async function countdown(n) {
    clear(view);
    const num = h('div', { class: 'countdown' }, String(n));
    view.append(h('div', { class: 'center-screen' }, h('p', { class: 'lead' }, 'Get ready…'), num));
    for (let k = n; k > 0; k--) {
      num.textContent = String(k);
      await sleep(1000);
      if (cancelled) return;
    }
  }

  async function segmentIntro(taskId, k, total, sub = '') {
    clear(view);
    const btn = h('button', { class: 'btn btn-primary', type: 'button', style: { minWidth: '200px', minHeight: '56px' } }, 'Start');
    view.append(h('div', { class: 'center-screen' },
      total > 1 ? h('p', { class: 'small' }, `Task ${k + 1} of ${total}${sub ? ' · ' + sub : ''}`) : null,
      h('h1', {}, TASK_INFO[taskId].name),
      h('p', { class: 'lead', style: { maxWidth: '320px' } }, TASK_INFO[taskId].how),
      btn));
    await waitClick(btn);
  }

  function restartButton(onConfirm) {
    let armed = false;
    let t;
    const b = h('button', { type: 'button', 'data-chrome': true }, 'Restart block');
    b.addEventListener('click', () => {
      if (armed) { clearTimeout(t); onConfirm(); return; }
      armed = true;
      b.textContent = 'Tap again to restart';
      t = setTimeout(() => { armed = false; b.textContent = 'Restart block'; }, 3000);
    });
    return b;
  }

  function runSeg(taskId, count, rng, log, opts = {}) {
    const task = TASKS[taskId]();
    const ctl = {};
    control = ctl;
    const ui = buildTaskScreen(view, {
      footerLabel: opts.footer || '',
      onSkip: () => ctl.skip?.(),
      extraFooter: opts.allowRestart ? restartButton(() => ctl.abort?.()) : null,
    });
    return runSegment({
      ui, task, count, rng, log, adapter, motion,
      practice: !!opts.practice,
      seqStart: opts.seqStart || 0,
      blockIndex: opts.blockIndex ?? -1,
      control: ctl,
      onTrial: opts.onTrial,
    });
  }

  // ---------- stages ----------

  function suggestId() {
    const nums = listSessions().map((s) => participantNumber(s.participantId)).filter(Number.isFinite);
    const n = nums.length ? Math.max(...nums) + 1 : 1;
    return `P${String(n).padStart(2, '0')}`;
  }

  let permissionRequest = null; // iOS motion-permission prompt started by the Start tap

  /** One screen: the next participant ID, its condition order, and Start (which also asks for motion access). */
  function startScreen() {
    return new Promise((resolve) => {
      clear(view);
      const pid = suggestId();
      const row = rowForParticipant(pid);
      const order = orderForRow(row);
      const go = h('button', { class: 'btn btn-primary btn-block', type: 'button', style: { minHeight: '56px' } }, 'Start');
      go.addEventListener('click', () => {
        // iOS shows the motion prompt only in response to a tap, so ask here, before anything async.
        if (motion.needsPermission() && motion.permission !== 'granted') permissionRequest = motion.requestPermission();
        const s = createSession({ participantId: pid, order, orderRow: row, sensor: motion.status(), thresholds: motion.thresholds });
        save(s);
        resolve(s);
      }, { once: true });
      view.append(h('div', { class: 'page' },
        h('h1', {}, `Participant ${pid}`),
        h('p', { class: 'lead' }, `While walking, you will find and tap ${CONFIG.trials.list} names in a contact list, twice: once with each interface.`),
        h('ol', { class: 'lead' }, order.map((code) => h('li', {}, IFACE_LABEL[CONDITIONS.find((c) => c.code === code).iface]))),
        go));
    });
  }

  /** Make sure motion data is arriving. Shows a screen only when it is not (no permission yet, denied, no sensor). */
  async function ensureSensors() {
    if (permissionRequest) await permissionRequest;
    if (motion.source === 'none') await motion.waitForDeviceSamples(1500);
    while (!cancelled && motion.source === 'none') {
      await new Promise((resolve) => {
        clear(view);
        const off = motion.on('status', () => { if (motion.source !== 'none') done(); });
        const dispose = () => { off(); disposers.delete(dispose); };
        disposers.add(dispose);
        const done = () => { dispose(); resolve(); };
        const needPerm = motion.needsPermission() && motion.permission !== 'granted';
        view.append(h('div', { class: 'page' },
          h('h1', {}, 'Motion sensors needed'),
          h('p', { class: 'lead' }, 'WalkMode uses the phone’s accelerometer to tell when you are walking. Nothing leaves this phone.'),
          motion.permission === 'denied' ? h('div', { class: 'banner banner-err' }, 'Motion access was denied. On iPhone: close the app or tab, reopen it, and tap Allow.') : null,
          h('div', { class: 'stack' },
            needPerm ? h('button', {
              class: 'btn btn-primary btn-block', type: 'button',
              onclick: async () => { await motion.requestPermission(); await motion.waitForDeviceSamples(1200); done(); },
            }, 'Enable motion sensors') : null,
            h('button', { class: 'btn btn-block btn-sm', type: 'button', onclick: () => { motion.enableSim(true); done(); } }, 'Use simulated sensor (desktop testing)'))));
      });
    }
    return !cancelled;
  }

  async function runBlock(session, i) {
    const cond = CONDITIONS.find((c) => c.code === session.order[i]);
    for (;;) {
      // Intro
      clear(view);
      const start = h('button', { class: 'btn btn-primary', type: 'button', style: { minWidth: '220px', minHeight: '56px' } }, 'Start block');
      const walking = cond.mobility === 'walking';
      view.append(h('div', { class: 'center-screen' },
        h('p', { class: 'small' }, `Block ${i + 1} of ${session.order.length}`),
        h('div', { class: 'cond-badges' },
          h('span', { class: `cond-badge ${cond.iface === 'walkmode' ? 'wm' : ''}` }, IFACE_LABEL[cond.iface]),
          h('span', { class: `cond-badge ${walking ? 'walk' : ''}` }, MOBILITY_LABEL[cond.mobility])),
        h('h1', {}, walking ? 'Walk the route' : 'Stand still'),
        h('p', { class: 'lead', style: { maxWidth: '340px' } }, walking
          ? 'Start walking along the route at your normal pace, then tap Start. Keep walking until the block is done.'
          : 'Stand at the marked spot, then tap Start. Stay standing for the whole block.'),
        h('p', { class: 'lead', style: { maxWidth: '340px' } }, cond.iface === 'walkmode'
          ? 'WalkMode is ON: the layout enlarges automatically while you walk.'
          : 'Standard interface: the layout stays the same.'),
        motion.source === 'sim' ? h('div', { class: 'banner banner-warn' }, 'SIMULATED SENSOR — press W to toggle walking') : null,
        h('div', { class: 'chips' }, session.order.map((code, k) =>
          h('span', { class: `chip ${k < i ? 'is-done' : k === i ? 'is-current' : ''}` }, `${k + 1}`))),
        start));
      // Desktop testing: the simulated participant starts walking when told to, before tapping Start,
      // so the detector already reports walking when the block begins (as with a real participant).
      if (motion.source === 'sim') motion.setSimWalking(walking);
      await waitClick(start);
      if (cancelled) return;

      adapter.setEnabled(cond.iface === 'walkmode', 'block-start');
      const log = new BlockLog({ index: i, condition: cond, motion, adapter });
      await countdown(CONFIG.countdownSec);
      if (cancelled) { log.finish(); return; }

      let restart = false;
      let seq = 0;
      for (const [k, taskId] of TASK_ORDER.entries()) {
        await segmentIntro(taskId, k, TASK_ORDER.length);
        if (cancelled) { log.finish(); return; }
        const attempt = session.abortedBlocks.filter((b) => b.index === i).length; // a restart gets new stimuli
        const res = await runSeg(taskId, CONFIG.trials[taskId], makeRng(session.participantId, cond.code, taskId, attempt), log, {
          seqStart: seq, blockIndex: i, allowRestart: true,
          footer: `Block ${i + 1}/${session.order.length} · ${condLabel(cond)}`,
          onTrial: () => { session.currentBlock = log.snapshot(); save(session); },
        });
        seq += res.trials.length;
        if (cancelled) { log.finish(); return; }
        if (res.aborted) { restart = true; break; }
      }
      const data = log.finish();
      adapter.setEnabled(false, 'block-end');
      if (motion.source === 'sim') motion.setSimWalking(false);

      if (restart) {
        session.abortedBlocks.push({ ...data, abortedAt: Date.now(), reason: 'restart' });
        session.currentBlock = null;
        save(session);
        continue;
      }
      session.blocks.push(data);
      session.currentBlock = null;
      save(session);
      return;
    }
  }

  function showDone(session) {
    clear(view);
    removeEventListener('beforeunload', guard);
    view.append(h('div', { class: 'page' },
      h('h1', {}, 'Thank you!'),
      h('p', { class: 'lead' }, 'You can stop walking now. The session is complete. Export the data before closing this page (it also stays saved on this phone under Sessions).'),
      exportPanel(session),
      h('a', { class: 'btn btn-block', href: '#/' }, 'Back to home')));
  }

  // ---------- main flow ----------
  async function flow() {
    let session;
    if (params.resume) {
      session = loadSession(params.resume);
      if (!session) {
        await infoScreen({ title: 'Session not found', body: ['It may have been deleted.'], button: 'Home' });
        location.hash = '#/';
        return;
      }
      if (session.status === 'complete') {
        // e.g. a reload on the Thank-you page, whose URL is this resume link: show the export page,
        // not the sensor screen, and don't make the finished session current again.
        showDone(session);
        return;
      }
      if (session.currentBlock) {
        session.abortedBlocks.push({ ...session.currentBlock, abortedAt: Date.now(), reason: 'resumed' });
        session.currentBlock = null;
        save(session);
      }
      if (session.thresholds) motion.setThresholds(session.thresholds);
    } else {
      motion.restoreDeviceThresholds(); // this phone's saved Sensitivity settings (or the defaults)
      session = await startScreen();
    }
    if (cancelled || !session) return;
    setCurrentSessionId(session.sessionId);
    // A reload (or iOS tab eviction) now resumes this session instead of starting a new one.
    history.replaceState(null, '', `#/study/resume/${encodeURIComponent(session.sessionId)}`);

    if (!(await ensureSensors())) return;
    session.sensor = motion.status();
    session.thresholds = motion.thresholds;
    save(session);

    for (let i = session.blocks.length; i < session.order.length; i++) {
      await runBlock(session, i);
      if (cancelled) return;
      if (i < session.order.length - 1) {
        await infoScreen({
          title: `Block ${i + 1} of ${session.order.length} done`,
          body: ['You can stop walking now. Take a short break.', 'Tap Continue when you are ready for the next block.'],
        });
        if (cancelled) return;
      }
    }
    session.stage = 'done';
    session.status = 'complete';
    session.completedAt = Date.now();
    save(session);
    setCurrentSessionId(null);
    showDone(session);
  }

  flow().catch((e) => {
    console.error(e);
    if (cancelled) return;
    clear(view);
    view.append(h('div', { class: 'page' }, h('h1', {}, 'Something went wrong'),
      h('pre', { style: { whiteSpace: 'pre-wrap' } }, String(e?.stack || e)),
      h('p', {}, 'Data saved so far is kept. Use Home → Resume to continue.'),
      h('a', { class: 'btn', href: '#/' }, 'Home')));
  });

  return () => {
    cancelled = true;
    control.abort?.();
    for (const d of [...disposers]) d();
    adapter.setOverride(null, 'leave');
    adapter.setEnabled(false, 'leave');
    if (motion.source === 'sim') motion.setSimWalking(false);
    document.body.classList.remove('in-study');
    removeEventListener('beforeunload', guard);
    keepAwake(false);
  };
}
