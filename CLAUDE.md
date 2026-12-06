# WalkMode — notes for Claude sessions

HCI class project (Stony Brook). The README covers usage; this file records state and conventions that the code doesn't show.

## What this is
- A static mobile web app (vanilla ES modules, **no build step, no dependencies, no server**) that detects walking from `devicemotion` and switches `<html data-mode>` to enlarge touch targets.
- A built-in within-subjects study: **Standard vs WalkMode, both while walking** (2 blocks, order AB/BA by participant number; each block is 4 trials of the contacts task only, `CONFIG.studyTasks`; the Demo page keeps all three tasks), analysed with one paired t-test per measure. Simplified on 2026-12-05 at the user's request: no setup or demographic questions (the participant ID is assigned automatically), no calibration, no practice, no standing blocks, no NASA-TLX or preference questionnaire. Don't add any of these back without asking.
- A Python analysis pipeline.
- An ACM `acmart` report draft.

Hosted on GitHub Pages: https://anhtienng.github.io/WalkMode-HCI/. Phones only expose motion sensors over HTTPS.

## Commands
- App: `python3 -m http.server 8000`, then open `localhost:8000/?sim=1`. On a desktop the sensor is simulated; press **W** to toggle walking.
- Tests: `npm test` (Node ≥ 18; `node --test tests/*.test.mjs`).
- Browser walkthrough: `npm run e2e` (Playwright, WebKit + Chromium, ~7 min; needs `npx playwright install chromium webkit`). `npm run screenshots` regenerates `report/screenshots/`.
- Analysis: `pip install -r analysis/requirements.txt`, then `python analysis/analyze.py` (reads `data/*.json`).
- Pipeline test: `python analysis/make_synthetic.py && python analysis/analyze.py --data analysis/synthetic`.
- Report: Overleaf, or `cd report && latexmk -pdf walkmode.tex` (needs `acmart`).

## Current state (as of 2026-11-18)
- **The UI has run end to end in Playwright** (WebKit and Chromium with mobile emulation and touch, simulated sensor), on 2026-11-18. `npm run e2e` repeats that walkthrough; the bugs it found are fixed.
  - Not yet tried on a real iPhone and Android phone via Pages (real sensors, real Safari/Chrome, HTTPS). That is the next priority.
  - WebKit has no touch-move in Playwright, so there drags and held fingers are dispatched as pointer events from script. Chromium uses real CDP touch.
- `report/screenshots/` comes from `npm run screenshots` (WebKit, iPhone 14, simulated sensor).
- **`report/generated/` contains SYNTHETIC placeholder outputs** (figures, `tables.tex`, `numbers.tex`). The report shows a red banner while `\IsSynthetic=1`. Never present these numbers as results. Re-run `analyze.py` on real data.
- `report/walkmode.tex` has `\todo{}` markers for participants, apparatus, route and interpretation. `references.bib` was written from memory and every entry must be verified.
- No participant data has been collected yet.
- **Both reports still describe the old 2×2 design** (standing blocks, calibration, practice, NASA-TLX, preferences, demographics): `report/walkmode.tex` and `report/final/walkmode_report.tex` (untracked, written in another session). Their method and results sections need rewriting for the two-condition walking design; `analyze.py` no longer defines the standing, TLX and preference macros they use.

## Conventions and invariants
- **All tunables live in `js/config.js`.** `js/adapt.js` generates the per-mode CSS variables from it. Don't hard-code sizes in CSS.
- **Pure modules must stay DOM-free** so the Node tests can import them: `detector.js`, `taps.js`, `latin.js`, `rng.js`, `signals.js`, `config.js`.
- **Taps are classified at touch-down.** Classes are `hit`, `selection_error`, `miss`, `chrome` and `ignored`.
  The target is the element under the contact point (`elementFromPoint`), not `e.target`: Chrome's touch adjustment retargets a touch in a gap to the nearest button, Safari's doesn't.
- **`[data-chrome]` marks app UI** (header, footer, demo bar); taps there are excluded from task measures.
- **Option-button groups must use `<div class="field">`, never `<label>`.** A label forwards taps on its text to the first button inside it, which silently recorded wrong answers once.
- **The session schema is `walkmode-session/2`** (two walking conditions; `/1` was the old 2×2 design, which `analyze.py` skips). `js/config.js`, `analysis/analyze.py` and `analysis/make_synthetic.py` all depend on it; change all three together.
- **Participant data goes in `data/`, which is git-ignored** because the repo is public. Never commit exported sessions.
- **The counterbalancing square in `js/latin.js` (now AB/BA) must stay identical in three places:** the code, the table in `study/protocol.md`, and `SQUARE` in `analysis/make_synthetic.py`.
- **Charts use one interface encoding:** Standard = `#2a78d6` (blue), WalkMode = `#eb6834` (orange).
