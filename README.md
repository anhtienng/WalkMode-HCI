# WalkMode

A movement-aware mobile web interface. When the phone's accelerometer detects **walking**, touch targets get bigger and the spacing between them grows. When the user **stops**, the standard layout returns. The repo also contains everything needed to run and analyse a 2 × 2 within-subjects study (Interface: Standard / WalkMode × Mobility: Standing / Walking) for an HCI class project.

| Part | Where |
|---|---|
| Mobile web app (no build step, no server) | `index.html`, `css/`, `js/` |
| Unit tests (detector, Latin square, tap classification) | `tests/` |
| Analysis: stats, figures, LaTeX tables | `analysis/` |
| Study protocol and consent template | `study/` |
| Report draft (ACM `acmart`) | `report/` |

## 1. Run it locally (desktop)

```bash
python3 -m http.server 8000
```

Open <http://localhost:8000/?sim=1>. If you are working on the cluster through VS Code, the port is forwarded automatically; check the **Ports** tab.

A desktop has no motion sensor, so the app falls back to a **simulated sensor**: press **W** to toggle simulated walking. Things to try:
- The **Sensor monitor** shows the detector's signal.
- **Demo** runs the three tasks with *Auto*, *Standard* or *Walking* layouts.
- **New study session** runs the full study flow. In walking blocks the simulator walks automatically.

## 2. Deploy to GitHub Pages (needed for phones)

Phones expose motion sensors only to **HTTPS** pages, so the app must be served over HTTPS. GitHub Pages provides that for free.

- Repository: <https://github.com/anhtienng/WalkMode-HCI>
- Live app: **<https://anhtienng.github.io/WalkMode-HCI/>**

To publish, go to the repository's **Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)` → Save**. The site goes live about a minute later. From then on, every `git push` to `main` redeploys it.

On the study phone:
1. Open that URL.
2. Add it to the home screen (iOS: Share → *Add to Home Screen*; Android: ⋮ → *Install app*). This hides the browser bars.
3. On iPhone, tap **Enable** on the home screen to allow motion access.
4. Walk around with **Sensor monitor** open to check that walking is detected.

Participant data is **not** in the repo (`data/` is git-ignored), so the public Pages site never contains study data.

## 3. Run a session

Follow [`study/protocol.md`](study/protocol.md). In short:
1. **New study session.** Enter the participant ID (P01, P02, …). The condition order comes from a balanced Latin square.
2. **Sensors.** Enable motion access, then calibrate (~30 s: stand and tap dots, then walk).
3. **Practice** in both layouts.
4. **Four blocks.** Each block runs the app launcher (10 trials), contacts (6) and settings (5), followed by NASA-TLX.
5. **Final preference questionnaire, then export** (share sheet, download, or copy).

Data autosaves after every trial. If the page is closed, **Home → Resume** continues the session; an interrupted block restarts with fresh stimuli.

Copy each exported `walkmode_<ID>_<date>.json` into `data/`.

## 4. Analyse

```bash
module load scipy-stack/2026a        # on the cluster; elsewhere: pip install -r analysis/requirements.txt
python analysis/analyze.py           # reads data/*.json
```

**Outputs:**
- `analysis/output/summary.md` — means with within-subject 95% CIs, 2×2 RM-ANOVA, Holm-corrected planned comparisons, TOST equivalence for standing, detector behaviour, preferences.
- `analysis/output/*.csv` — tidy tables of trials, taps, TLX, blocks, preferences and per-participant aggregates.
- `report/generated/` — figures (`fig_*.pdf/png`), `tables.tex` and `numbers.tex`, which the report includes automatically.

To test the pipeline before you have data:

```bash
python analysis/make_synthetic.py                  # 12 SYNTHETIC participants → analysis/synthetic/
python analysis/analyze.py --data analysis/synthetic
```

Synthetic data is labelled as such everywhere, including a red banner in the report. **Never report it as results.** The analysis refuses to mix synthetic and real sessions.

> The files currently in `report/generated/` were produced from synthetic data. Re-run `analyze.py` on your real data before writing up.

## 5. Report

`report/walkmode.tex` is an ACM `sigconf` draft covering introduction, related work, system design, method, results, discussion and limitations. Upload the `report/` folder to Overleaf, which includes `acmart`, or compile locally with `latexmk -pdf walkmode.tex` if `acmart` is installed. Search for `TODO` to find the parts only you can fill in: participants, apparatus, route, interpretation. Verify every entry in `references.bib` before submitting.

## 6. Tests

```bash
module load nodejs/24.22.3     # on the cluster
npm test                        # node --test tests/*.test.mjs
```

### Browser walkthrough (Playwright)

`tests/e2e/` drives the app with touch input in WebKit (closest to iPhone Safari) and Chromium, on an iPhone 14 screen (390 × 664) and a small 375 × 548 screen:
- `session.spec.mjs` runs a complete session as **P99** with the simulated sensor: setup, calibration, practice, 4 blocks with NASA-TLX, survey and export. It includes deliberate wrong taps and taps in gaps or on labels, a list scroll, a finger held down while the layout wants to change, a block restart, and reloads in the middle of a block and during a TLX. It then checks the exported JSON tap by tap and runs `analysis/analyze.py` on it, writing into `test-results/`, not `data/` or `report/generated/`.
- `pages.spec.mjs` covers Home, Demo, Sensor monitor and Sessions.

Both fail on any console error.

```bash
npm install
npx playwright install chromium webkit
npm run e2e            # ~7 min; serves the repo with python3 -m http.server 8000 (or reuses a running one)
npm run screenshots    # WebKit iPhone 14 only; rewrites the figures in report/screenshots/
```

The analysis step uses `.venv/bin/python` if it exists, otherwise `python3` (override with `PYTHON=…`). It is skipped with a warning if numpy, pandas, scipy or matplotlib is missing. Traces and the P99 export land in `test-results/`, which is git-ignored.

## How it works

```
devicemotion ──► WalkDetector ──state──► Adapter ──data-mode──► CSS size tokens
 (js/motion.js)   (js/detector.js)        (js/adapt.js)          (css/app.css, from js/config.js)
                                              │
 taps (js/logger.js) ─► TrialRunner (js/tasks/runner.js) ─► session log ─► export (js/export.js)
```

### Walking detector (`js/detector.js`)

The detector works on the magnitude of acceleration including gravity, which doesn't depend on how the phone is held. It removes gravity with a 1 s moving average and smooths the result lightly. Every 100 ms it computes three features over a 2 s window:
- **σ**: motion variability.
- **Cadence**: steps per second, from peaks in the signal.
- **Rhythm regularity**: the coefficient of variation of the intervals between steps.

A window counts as walking when σ ≥ 0.6 m/s², cadence is 1.2–3 Hz and the rhythm is regular. Hysteresis then decides the state: walking-like windows must persist 0.3 s to switch on, and still-like windows 1 s to switch off. The rhythm check is what keeps tap jolts from counting as walking.

Calibration sets per-participant thresholds. In simulation the detector switches on about 1.6 s after walking starts and off about 2 s after stopping. It ignores tap jolts and pauses of up to about 1 s; a pause of 1.5 s or more returns the standard layout (see the tests). The hold times are short on purpose, to favour responsiveness.

### Adaptation (`js/adapt.js`)

A single attribute, `<html data-mode>`, switches between the **standard** and **walking** size sets in `js/config.js`:

| | Standard | Walking |
|---|---|---|
| Icons | 40 px | 64 px |
| Gaps | 6 px | 16 px |
| Rows | 44 px | 64 px |
| Switches | 40 × 24 | 60 × 36 |
| Grid columns | 5 | 4 |

The default **touch-idle** policy defers a layout change while a finger is down and for 700 ms afterwards, so targets never move under a tap. The contacts list also keeps its scroll position across the change.

### Logging (`js/logger.js`, `js/tasks/runner.js`)

- Each **tap** is classified where the finger *lands*:
  - `hit`: the target the current step needs.
  - `selection_error`: another target.
  - `miss`: empty space.

  Each tap record also stores its offset from the target centre, the target's size, the current mode and the detector state.
- Each **trial** records its time, errors, misses, timeout and any mode switches during it.
- Each **block** records a 1 Hz motion summary and the timelines of detector and layout changes.

### Configuration

Everything tunable is in `js/config.js`: sizes, detector thresholds, trial counts, timeouts and the switch policy. The detector's **Sensitivity** can also be adjusted live in **Sensor monitor** and saved per device: the *Walk* / *Stop threshold* (θ_in / θ_out on σ, shown as "Movement") and the *Turn-on* / *Turn-off delay* (the hold times). Calibration replaces only the two thresholds; every session records all four values it ran with in `thresholds`.

## Troubleshooting

| Symptom | Fix |
|---|---|
| "Motion sensors not active" on a phone | The page must be HTTPS (GitHub Pages). On iPhone, tap **Enable** → Allow. If you tapped Deny, close the tab or app and reopen it. On Android Chrome, check Site settings → Motion sensors. |
| Walking is not detected | Open **Sensor monitor** while walking. If the blue *Movement* line stays below the dashed walk-threshold line, lower *Walk threshold* (or calibrate in the study flow). |
| The layout switches while standing | Raise *Walk threshold*, or calibrate. |
| The layout reacts too slowly | Lower *Turn-on delay* or *Turn-off delay* in **Sensor monitor**. About 1–1.5 s of step recognition comes on top of each delay. |
| The layout switches back at every short stop | Raise *Turn-off delay*. |
| Exported file not found on iPhone | Use **Share files → Save to Files** or AirDrop, or **Copy JSON** and paste it into a note. |

## Privacy

Everything stays on the phone (localStorage) until you export it. The app makes no network requests besides loading its own files.
