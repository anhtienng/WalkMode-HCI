# WalkMode study protocol

Experimenter guide for running one session (~5 min per participant).

## 1. Design at a glance

| | |
|---|---|
| Design | Within-subjects, two conditions, **both while walking**: **Standard** interface vs **WalkMode** |
| Order | Counterbalanced (AB/BA), assigned automatically from the participant ID: odd numbers Standard first, even numbers WalkMode first |
| Task per block | Contacts × 4: find and tap the named contact in a scrolling list (no app launcher, no settings) |
| Measures | Completion time, selection errors, missed taps (per trial), detector logs |
| Analysis | One paired t-test per measure, WalkMode vs Standard (Holm-corrected over the three measures) |
| Sample | An even number (e.g. 12 or 16) so both orders are used equally |

Condition orders. The app shows the order on its start screen:

| Order | Block 1 | Block 2 |
|---|---|---|
| A (P01, P03, P05…) | Standard · Walking | WalkMode · Walking |
| B (P02, P04, P06…) | WalkMode · Walking | Standard · Walking |

There are no setup questions, no calibration, no practice round and no questionnaires: the session goes straight to the tasks.

## 2. Before the study (once)

- [ ] Check with your instructor whether the class project needs IRB review or an exemption. Adapt `study/consent.md`.
- [ ] Deploy the app to GitHub Pages (see README) and open it on the study phone.
- [ ] Add the page to the home screen (iOS: Share → *Add to Home Screen*; Android: ⋮ → *Install app*). This hides the browser bars, so the layout is the same for everyone. Run every session from this home-screen app: it keeps its own storage, separate from Safari.
- [ ] Pick the walking route: an indoor corridor loop of about 20–40 m, level, no stairs or doors, low traffic. Mark a start point.
- [ ] Open **Sensor monitor**, walk the route, and confirm the state turns *Walking* within ~3 s and returns to *Stationary* a few seconds after stopping. If it doesn't, adjust the *Sensitivity* settings and tap *Save on this device*. Settle all four settings before the first participant and keep them fixed for the whole study; every session records the values it ran with (`thresholds`).
- [ ] Run 1–2 pilot participants. Export their data and run the analysis to check that the files parse. Treat pilot data as pilot data: don't include it in the results.

## 3. Before each session

- [ ] Phone charged (>50 %), brightness at about 75 % with auto-brightness off, Do Not Disturb on, auto-lock not an issue (the app holds a wake lock).
- [ ] Previous session exported (Home → Sessions & export).
- [ ] App open on the home screen. The green dot in the header means the phone's sensors are active. An orange dot means **simulated**, which is wrong for a real session.
- [ ] Route clear. Have a printed consent form and a pen.

## 4. Session script

Say the quoted text more or less as written so every participant hears the same instructions.

### 4.1 Welcome and consent (~2 min)

> "Thanks for coming. Today you'll find and tap names in a phone's contact list while walking down this corridor, twice: once with each of two versions of an interface. We are testing the interfaces, not you. Tell me at any time if you want to stop. I'll walk behind you for safety."

Get signed consent.

### 4.2 Start (~30 s)

1. Tap **New study session**. The screen shows the participant ID (assigned automatically: P01, P02, …) and the order of the two blocks. Write the ID on the consent form's data sheet, not the name.
2. Tap **Start**. On iPhone, allow motion access if asked.

> "Hold the phone in your dominant hand and use only your thumb. Work at a natural pace: try to be accurate, but don't slow down artificially."

### 4.3 Blocks (2 × ~1 min)

For each block the app shows the condition, for example **WalkMode · Walking**, and the participant starts walking first, then taps **Start block**.

> "Start walking the loop at your normal pace and keep walking until the screen says the block is done. If you reach the end, turn around and keep going."

- **WalkMode block:**
  > "In this block the layout may get bigger automatically while you walk."
- **Standard block:**
  > "In this block the layout stays the same."

Each block is the contacts task: 4 names to find and tap in a scrolling list. It starts with a short instruction screen and a **Start** button.

During the blocks, walk 1–2 m behind the participant on their non-dominant side. Watch for obstacles and people.

If something interrupts a block (someone blocks the route, a phone call, a stumble), tap **Restart block** twice in the footer. The partial data is kept separately and the block starts over. Use **Skip trial** only if a trial is stuck.

After block 1 the screen says the participant can **stop walking**. Offer a short break, then tap **Continue** for block 2.

### 4.4 Export and wrap-up (~1 min)

- On the **Thank you** screen, tap **Share files** (AirDrop or email to yourself) or **Download JSON**.
- Copy the `.json` file into the repository's `data/` folder on your computer. The folder is git-ignored, so participant data is never pushed to the public repository.
- Thank the participant.

## 5. Data handling

- Use participant IDs only; never write names into the app. Store consent forms separately from the data.
- Keep `data/` out of git (already in `.gitignore`). GitHub Pages repositories are public.
- After exporting, keep sessions on the phone until the analysis is done, then delete them (Sessions → Delete, tap twice).

## 6. Analysis

```bash
.venv/bin/python analysis/analyze.py   # reads data/*.json (elsewhere: pip install -r analysis/requirements.txt first)
```

Results go to `analysis/output/summary.md`. Figures and LaTeX for the report go to `report/generated/`.
