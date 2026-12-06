#!/usr/bin/env python3
"""WalkMode study analysis.

Reads session JSON files exported by the app (schema walkmode-session/2), builds tidy tables,
compares the two within-subjects conditions, both while walking (Interface: Standard vs
WalkMode, order counterbalanced AB/BA), and writes figures + LaTeX for the report.

    module load scipy-stack/2026a            # on the cluster (numpy, pandas, scipy, matplotlib)
    python analysis/analyze.py               # reads data/*.json
    python analysis/analyze.py --data analysis/synthetic   # pipeline test with synthetic data

Outputs
    analysis/output/   tidy CSVs (trials, taps, blocks, participants, agg), stats.json, summary.md
    report/generated/  fig_*.pdf/.png, tables.tex, numbers.tex (LaTeX macros for the report)

Statistics
    * Completion time: geometric mean of successful trials per participant x condition,
      tested on the log scale. Selection errors and missed taps: mean per trial.
    * One two-tailed paired t-test per measure, WalkMode vs Standard, one value per participant
      and condition. Holm correction over the three measures. Reported: M (SD) per condition,
      mean difference with 95% CI (for time: ratio WalkMode/Standard), t(df), p, d_z.
    * Descriptives for the report: participants, data, detector behaviour, tap accuracy,
      per-task time change.
"""
from __future__ import annotations

import argparse
import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd

try:
    from scipy import stats
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    from matplotlib.patches import Rectangle
except ImportError as e:  # pragma: no cover
    sys.exit(f"Missing dependency ({e.name}). On the cluster run: module load scipy-stack/2026a\n"
             "Elsewhere: pip install -r analysis/requirements.txt")

ROOT = Path(__file__).resolve().parents[1]
SCHEMA = "walkmode-session/2"  # must match CONFIG.schema in js/config.js and analysis/make_synthetic.py
# The two conditions, both while walking (Standard first = the comparison baseline).
CONDS = [("standard", "walking"), ("walkmode", "walking")]
CODE = {("standard", "walking"): "STD-WALK", ("walkmode", "walking"): "WM-WALK"}
IFACE_LABEL = {"standard": "Standard", "walkmode": "WalkMode"}
MOB_LABEL = {"standing": "Standing", "walking": "Walking"}
TASK_LABEL = {"grid": "App launcher", "list": "Contacts", "nav": "Settings"}

# Measures analysed (key, label, short label for macros, use log for inference)
MEASURES = [
    ("time_s", "Completion time (s)", "Time", True),
    ("errors", "Selection errors / trial", "Errors", False),
    ("misses", "Missed taps / trial", "Misses", False),
]

# ---- chart styling (reference palette slots 1-2, validated; see README) ----
COLOR = {"standard": "#2a78d6", "walkmode": "#eb6834"}
NEUTRAL = "#b9b8b3"
INK, INK2, GRIDC = "#0b0b0b", "#52514e", "#e4e3df"
plt.rcParams.update({
    "font.family": "sans-serif", "font.size": 8, "axes.titlesize": 8.5, "axes.labelsize": 8,
    "axes.edgecolor": INK2, "axes.labelcolor": INK, "xtick.color": INK2, "ytick.color": INK2,
    "axes.spines.top": False, "axes.spines.right": False, "axes.grid": True, "axes.grid.axis": "y",
    "grid.color": GRIDC, "grid.linewidth": 0.6, "axes.axisbelow": True, "legend.frameon": False,
    "figure.dpi": 150, "savefig.bbox": "tight", "savefig.pad_inches": 0.03, "pdf.fonttype": 42,
})


# =============================================================== loading
def load_sessions(data_dirs: list[Path], include_incomplete: bool) -> list[dict]:
    seen: dict[str, dict] = {}
    for d in data_dirs:
        files = [d] if d.is_file() else sorted(d.rglob("*.json"))
        for f in files:
            try:
                s = json.loads(f.read_text())
            except (json.JSONDecodeError, UnicodeDecodeError):
                print(f"  skip {f}: not JSON", file=sys.stderr)
                continue
            if not isinstance(s, dict) or not str(s.get("schema", "")).startswith("walkmode-session/"):
                continue
            if s["schema"] != SCHEMA:
                print(f"  skip {f}: {s['schema']} is the old 4-condition design; this analysis reads {SCHEMA}", file=sys.stderr)
                continue
            prev = seen.get(s["sessionId"])
            if prev is None or s.get("updatedAt", 0) > prev.get("updatedAt", 0):
                s["_file"] = str(f)
                seen[s["sessionId"]] = s
    sessions = []
    for s in seen.values():
        n = len(s.get("blocks", []))
        if n < len(CONDS) and not include_incomplete:
            print(f"  exclude {s['participantId']} ({s['_file']}): {n}/{len(CONDS)} blocks", file=sys.stderr)
            continue
        sessions.append(s)
    pids = [s["participantId"] for s in sessions]
    dup = {p for p in pids if pids.count(p) > 1}
    if dup:
        print(f"  WARNING: several sessions for {sorted(dup)}; keeping the most complete/latest of each", file=sys.stderr)
        best = {}
        for s in sessions:
            k = s["participantId"]
            if k not in best or (len(s["blocks"]), s.get("updatedAt", 0)) > (len(best[k]["blocks"]), best[k].get("updatedAt", 0)):
                best[k] = s
        sessions = list(best.values())
    return sorted(sessions, key=lambda s: s["participantId"])


# =============================================================== tidy tables
def tidy(sessions: list[dict]) -> dict[str, pd.DataFrame]:
    trials, taps, blocks, parts = [], [], [], []
    for s in sessions:
        pid = s["participantId"]
        th = s.get("thresholds") or {}
        parts.append({"participant": pid, "synthetic": bool(s.get("synthetic")), "orderRow": s.get("orderRow"),
                      "order": " > ".join(s.get("order", [])), "sensor": (s.get("sensor") or {}).get("source"),
                      "aborted_blocks": len(s.get("abortedBlocks", [])),
                      "walkThreshold": th.get("enterSigma"), "stopThreshold": th.get("exitSigma"),
                      "holdOn": th.get("enterHoldSec"), "holdOff": th.get("exitHoldSec"),
                      "durationMin": ((s["completedAt"] - s["createdAt"]) / 60000
                                      if s.get("completedAt") and s.get("createdAt") else None),
                      "device": (s.get("device") or {}).get("userAgent", "")})
        for pos, b in enumerate(s.get("blocks", [])):
            c = b["condition"]
            key = dict(participant=pid, position=pos, condition=c["code"], iface=c["iface"], mobility=c["mobility"])
            for t in b["trials"]:
                trials.append({**key, "seq": t["seq"], "task": t["task"], "durationMs": t["durationMs"],
                               "success": bool(t["success"]), "timeout": bool(t["timeout"]), "outcome": t["outcome"],
                               "taps": t["taps"], "selectionErrors": t["selectionErrors"], "misses": t["misses"],
                               "firstTapMs": t.get("firstTapMs"), "modeAtStart": t.get("modeAtStart"),
                               "modeSwitches": t.get("modeSwitches", 0), "detectorAtStart": t.get("detectorAtStart")})
            for tp in b["taps"]:
                if tp.get("cls") not in ("hit", "selection_error", "miss"):
                    continue
                taps.append({**key, "seq": tp.get("seq"), "task": tp.get("task"), "cls": tp["cls"],
                             "dx": tp.get("dx"), "dy": tp.get("dy"), "edgeDist": tp.get("edgeDist"),
                             "w": tp.get("intendedW"), "h": tp.get("intendedH"), "mode": tp.get("mode"),
                             "durMs": tp.get("durMs")})
            m = b.get("motion") or []
            dtl = b.get("detectorTimeline") or []
            # layout changes the detector caused (not the ones made when a block starts)
            mtl = [e for e in (b.get("modeTimeline") or [])
                   if not e.get("initial") and str(e.get("reason", "")).startswith("detector")]
            first_walk = next((e["t"] / 1000 for e in dtl if e.get("state") == "walking" and not e.get("initial")), None)
            walking_samples = [x for x in m if x.get("state") == "walking"]
            blocks.append({**key, "durationS": (b.get("durationMs") or 0) / 1000, "n_trials": len(b["trials"]),
                           "sensor": b.get("sensorSource"),
                           "detectWalkFrac": (len(walking_samples) / len(m)) if m else np.nan,
                           "walkModeFrac": (sum(1 for x in m if x.get("mode") == "walking") / len(m)) if m else np.nan,
                           "firstWalkS": first_walk,
                           "anyWalkDetected": first_walk is not None,
                           "layoutSwitches": len(mtl),
                           "deferMs": [e["deferredMs"] for e in mtl if e.get("deferredMs") is not None],
                           "cadenceHz": float(np.nanmedian([x["cadence"] for x in walking_samples if x.get("cadence")])) if walking_samples else np.nan,
                           "sigmaMedian": float(np.nanmedian([x["sigma"] for x in m if x.get("sigma") is not None])) if m else np.nan})
    return {k: pd.DataFrame(v) for k, v in
            dict(trials=trials, taps=taps, blocks=blocks, participants=parts).items()}


def aggregate(T: dict[str, pd.DataFrame], by_task: bool = False) -> pd.DataFrame:
    tr = T["trials"]
    keys = ["participant", "iface", "mobility"] + (["task"] if by_task else [])
    ok = tr[tr.success]
    time = ok.groupby(keys)["durationMs"].apply(lambda x: float(np.exp(np.mean(np.log(x / 1000))))).rename("time_s")
    g = tr.groupby(keys)
    agg = pd.concat([time, g["selectionErrors"].mean().rename("errors"), g["misses"].mean().rename("misses"),
                     g["timeout"].mean().rename("timeout_rate"), g["success"].mean().rename("success_rate"),
                     g.size().rename("n_trials")], axis=1).reset_index()
    return agg


# =============================================================== statistics
def cells(agg: pd.DataFrame, dv: str) -> pd.DataFrame:
    """participant x 2 conditions (complete cases only)."""
    w = agg.pivot_table(index="participant", columns=["iface", "mobility"], values=dv)
    w = w.reindex(columns=pd.MultiIndex.from_tuples(CONDS))
    return w.dropna()


def fmt_p(p: float) -> str:
    if p is None or not np.isfinite(p):
        return "--"
    return "<.001" if p < 0.001 else f"={p:.3f}".replace("0.", ".")


def paired_t(a: np.ndarray, b: np.ndarray, log: bool) -> dict:
    """Two-tailed paired t-test of WalkMode (b) against Standard (a), one value per participant.

    For log measures (completion time) the test is on log(b) - log(a), and the difference and its
    95% CI are reported as the ratio b/a. Otherwise the difference is b - a in the measure's units."""
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    n = len(a)
    sd_ = lambda x: float(np.std(x, ddof=1)) if len(x) > 1 else np.nan
    r = {"n": n, "df": n - 1, "log": log,
         "mean_standard": float(np.mean(a)) if n else np.nan, "sd_standard": sd_(a),
         "mean_walkmode": float(np.mean(b)) if n else np.nan, "sd_walkmode": sd_(b),
         "diff_kind": "ratio" if log else "difference"}
    if n < 2:
        r.update(diff=np.nan, ci=[np.nan, np.nan], t=np.nan, p=np.nan, dz=np.nan)
        return r
    d = (np.log(b) - np.log(a)) if log else (b - a)
    m, s = float(d.mean()), float(d.std(ddof=1))
    if s == 0:  # every participant has the same difference (e.g. no errors at all in either condition)
        t, p, lo, hi, dz = (0.0, 1.0, m, m, np.nan) if m == 0 else (math.copysign(math.inf, m), 0.0, m, m, np.nan)
    else:
        se = s / math.sqrt(n)
        t = m / se
        p = float(2 * stats.t.sf(abs(t), n - 1))
        half = float(stats.t.ppf(0.975, n - 1) * se)
        lo, hi, dz = m - half, m + half, m / s
    if log:
        r.update(diff=math.exp(m), ci=[math.exp(lo), math.exp(hi)])
    else:
        r.update(diff=m, ci=[lo, hi])
    r.update(t=float(t), p=float(p), dz=float(dz))
    return r


def holm(ps: list[float]) -> list[float]:
    idx = sorted(range(len(ps)), key=lambda i: (np.inf if not np.isfinite(ps[i]) else ps[i]))
    adj = [np.nan] * len(ps)
    running = 0.0
    m = len(ps)
    for rank, i in enumerate(idx):
        if not np.isfinite(ps[i]):
            continue
        running = max(running, min(1.0, (m - rank) * ps[i]))
        adj[i] = running
    return adj


def ttests(agg: pd.DataFrame) -> dict:
    """One paired t-test per measure, WalkMode vs Standard (both walking); Holm over the measures."""
    out = {}
    for dv, label, short, log in MEASURES:
        if dv not in agg or agg[dv].isna().all():
            continue
        w = cells(agg, dv)
        out[dv] = paired_t(w[CONDS[0]].to_numpy(float), w[CONDS[1]].to_numpy(float), log)
    for dv, p_adj in zip(out, holm([r["p"] for r in out.values()])):
        out[dv]["p_holm"] = p_adj
    return out


def within_ci(agg: pd.DataFrame, dv: str, log: bool) -> pd.DataFrame:
    """Cousineau-Morey within-subject 95% CIs per condition. Log measures are summarised geometrically."""
    w = cells(agg, dv)
    y = np.log(w) if log else w
    n, J = y.shape
    norm = y.sub(y.mean(axis=1), axis=0) + float(y.to_numpy().mean())
    sd = norm.std(ddof=1) * math.sqrt(J / (J - 1))
    half = stats.t.ppf(0.975, n - 1) * sd / math.sqrt(n) if n > 1 else sd * np.nan
    m = y.mean()
    rows = []
    for c in CONDS:
        lo, mid, hi = m[c] - half[c], m[c], m[c] + half[c]
        if log:
            lo, mid, hi = np.exp(lo), np.exp(mid), np.exp(hi)
        rows.append({"iface": c[0], "mobility": c[1], "mean": float(mid), "lo": float(lo), "hi": float(hi),
                     "sd": float(w[c].std(ddof=1)), "n": n})
    return pd.DataFrame(rows)


def detector_stats(blocks: pd.DataFrame) -> dict:
    out = {}
    for (iface, mob), g in blocks.groupby(["iface", "mobility"]):
        defer = [x for lst in g.deferMs for x in (lst or [])]
        out[CODE[(iface, mob)]] = {
            "detectWalkPct": float(100 * g.detectWalkFrac.mean()),
            "walkModePct": float(100 * g.walkModeFrac.mean()),
            "blocksWithWalkDetected": int(g.anyWalkDetected.sum()), "blocks": int(len(g)),
            "firstWalkS_median": float(g.firstWalkS.median()) if g.firstWalkS.notna().any() else None,
            "layoutSwitches_mean": float(g.layoutSwitches.mean()),
            "deferMs_median": float(np.median(defer)) if defer else None,
            "cadence_spm": float(60 * g.cadenceHz.median()) if g.cadenceHz.notna().any() else None,
        }
    walk = blocks[blocks.mobility == "walking"]
    per_p = 100 * walk.groupby("participant").detectWalkFrac.mean()
    wm_walk = blocks[(blocks.iface == "walkmode") & (blocks.mobility == "walking")]
    defer = [x for lst in wm_walk.deferMs for x in (lst or [])]
    out["summary"] = {
        "walkingBlocks_detectWalkPct_mean": float(per_p.mean()) if len(per_p) else None,
        "walkingBlocks_detectWalkPct_range": [float(per_p.min()), float(per_p.max())] if len(per_p) else None,
        "walkingBlocks_firstWalkS_median": float(walk.firstWalkS.median()) if walk.firstWalkS.notna().any() else None,
        "wmWalk_layoutSwitches_mean": float(wm_walk.layoutSwitches.mean()) if len(wm_walk) else None,
        "wmWalk_deferMs_median": float(np.median(defer)) if defer else None,
    }
    return out


def participant_stats(parts: pd.DataFrame) -> dict:
    settings = sorted({(r.walkThreshold, r.stopThreshold, r.holdOn, r.holdOff) for r in parts.itertuples()
                       if pd.notna(r.holdOn) and pd.notna(r.holdOff)})
    first = parts.order.str.split(" > ").str[0]
    return {"n": int(len(parts)),
            "standardFirst": int((first == CODE[CONDS[0]]).sum()), "walkmodeFirst": int((first == CODE[CONDS[1]]).sum()),
            "detectorSettings": [list(s) for s in settings],  # [walk threshold, stop threshold, turn-on s, turn-off s]
            "devices": sorted(set(parts.device.fillna("")) - {""})}


def data_stats(T: dict[str, pd.DataFrame]) -> dict:
    tr = T["trials"]
    n = int(len(tr))
    return {"trials": n,
            "timeouts": int(tr.timeout.sum()), "timeoutPct": float(100 * tr.timeout.mean()) if n else np.nan,
            "skipped": int((tr.outcome == "skipped").sum()),
            "restartedBlocks": int(T["participants"].aborted_blocks.sum()) if len(T["participants"]) else 0,
            "sessionMin_mean": (float(T["participants"].durationMin.astype(float).mean())
                                if len(T["participants"]) and T["participants"].durationMin.notna().any() else None)}


def tap_accuracy(taps: pd.DataFrame) -> dict:
    """Share of taps (all study tasks; now the contacts list) that landed inside the intended target, per condition."""
    t = taps[taps.dx.notna() & taps.w.notna() & taps.h.notna()]
    out = {}
    for (iface, mob), g in t.groupby(["iface", "mobility"]):
        inside = ((g.dx / g.w).abs() <= 0.5) & ((g.dy / g.h).abs() <= 0.5)
        out[CODE[(iface, mob)]] = {"insidePct": float(100 * inside.mean()), "taps": int(len(g))}
    return out


def task_time_change(agg_task: pd.DataFrame) -> dict:
    """Per task, while walking: WalkMode/Standard ratio of completion time, as a percentage change."""
    out = {}
    for task in TASK_LABEL:
        a = agg_task[agg_task.task == task]
        if a.empty:
            continue
        w = cells(a, "time_s")
        if len(w) < 2:
            continue
        r = paired_t(w[CONDS[0]].to_numpy(float), w[CONDS[1]].to_numpy(float), log=True)
        out[task] = {"ratio": r["diff"], "changePct": 100 * (r["diff"] - 1), "t": r["t"], "p": r["p"], "n": r["n"]}
    return out


# =============================================================== figures
XPOS = {"standard": 0, "walkmode": 1}


def paired_panel(ax, agg: pd.DataFrame, dv: str, log: bool, label: str):
    """Standard vs WalkMode: a thin gray line per participant, and each condition's mean with its
    within-subject 95% CI (geometric for log measures). The x-axis labels name the conditions."""
    w = cells(agg, dv)
    for _, row in w.iterrows():
        ax.plot([0, 1], [row[CONDS[0]], row[CONDS[1]]], color=NEUTRAL, lw=0.8, alpha=0.8, zorder=1)
    for r in within_ci(agg, dv, log).itertuples():
        x = XPOS[r.iface]
        if fin(r.lo) and fin(r.hi):
            ax.vlines(x, max(r.lo, 0), r.hi, color=COLOR[r.iface], lw=2, zorder=3)  # measures are >= 0
        ax.plot(x, r.mean, "o", color=COLOR[r.iface], ms=7, mec="white", mew=1.5, zorder=4)
    ax.set_xticks([0, 1], [IFACE_LABEL[c[0]] for c in CONDS])
    ax.set_xlim(-0.4, 1.4)
    ax.set_title(label, loc="left", color=INK)
    ax.set_ylim(bottom=min(0, ax.get_ylim()[0]))


def fig_main(agg, outdir):
    meas = [m for m in MEASURES if m[0] in agg and agg[m[0]].notna().any()]
    fig, axes = plt.subplots(1, len(meas), figsize=(7.0, 2.2), squeeze=False)
    for ax, (dv, label, _, log) in zip(axes[0], meas):
        paired_panel(ax, agg, dv, log, label)
    fig.tight_layout(w_pad=1.5)
    save(fig, outdir, "fig_main")


def fig_tasks(agg_task, outdir):
    """Per-task panels; only drawn when the study has more than one task (it now has only the contacts list)."""
    tasks = [t for t in TASK_LABEL if (agg_task.task == t).any()]
    if len(tasks) < 2:
        return
    fig, axes = plt.subplots(2, len(tasks), figsize=(2.35 * len(tasks), 3.8), squeeze=False)
    for col, task in enumerate(tasks):
        a = agg_task[agg_task.task == task]
        for row, (dv, label, log) in enumerate([("time_s", "Completion time (s)", True), ("errors", "Selection errors / trial", False)]):
            ax = axes[row, col]
            paired_panel(ax, a, dv, log, TASK_LABEL[task] if row == 0 else "")
            if col == 0:
                ax.set_ylabel(label)
    fig.tight_layout(h_pad=1.2, w_pad=1.0)
    save(fig, outdir, "fig_tasks")


def fig_taps(taps, outdir):
    t = taps[taps.dx.notna() & taps.w.notna()].copy()
    if t.empty:
        return
    t["nx"] = t.dx / t.w
    t["ny"] = t.dy / t.h
    fig, axes = plt.subplots(1, 2, figsize=(3.4, 1.95), sharex=True, sharey=True)
    for ax, (iface, mob) in zip(axes, CONDS):
        d = t[(t.mobility == mob) & (t.iface == iface)]
        ax.add_patch(Rectangle((-0.5, -0.5), 1, 1, fill=False, ec=INK2, lw=0.8, ls="--", zorder=1))
        ax.scatter(d.nx, d.ny, s=6, color=COLOR[iface], alpha=0.45, lw=0, zorder=2)
        inside = ((d.nx.abs() <= 0.5) & (d.ny.abs() <= 0.5)).mean() if len(d) else np.nan
        ax.set_title(IFACE_LABEL[iface], loc="left", fontsize=7.5)
        ax.text(0.97, 0.04, f"{100 * inside:.0f}% inside", transform=ax.transAxes, ha="right", va="bottom", fontsize=7, color=INK)
        ax.set_xlim(-1.3, 1.3)
        ax.set_ylim(-1.3, 1.3)
        ax.set_aspect("equal")
        ax.grid(True, axis="both")
        ax.set_xlabel("x offset (widths)")
    axes[0].set_ylabel("y offset (heights)")
    fig.tight_layout()
    save(fig, outdir, "fig_taps")


def save(fig, outdir: Path, name: str):
    fig.savefig(outdir / f"{name}.pdf")
    fig.savefig(outdir / f"{name}.png", dpi=200)
    plt.close(fig)


# =============================================================== writing
def tex_escape(s: str) -> str:
    return s.replace("&", r"\&").replace("%", r"\%").replace("_", r"\_").replace("#", r"\#")


def fin(x) -> bool:
    return x is not None and np.isfinite(x)


def num(x, nd: int = 2) -> str:
    if not fin(x):
        return "--"
    return f"{0.0 if abs(x) < 0.5 * 10 ** -nd else x:.{nd}f}"  # no "-0.00"


def tx(cell: str) -> str:
    """A table cell for LaTeX text mode: real minus signs."""
    return cell if cell == "--" else cell.replace("-", "$-$")


def p_plain(p) -> str:
    """.034 / <.001 (no '=' sign), for tables and the summary."""
    return fmt_p(p).lstrip("=") if fin(p) else "--"


def t_str(t) -> str:
    if t is None or np.isnan(t):
        return "--"
    return f"{t:.2f}" if np.isfinite(t) else ("+inf" if t > 0 else "-inf")


def nd_for(dv: str) -> int:
    return 2


def cmp_str(r: dict) -> str:
    """In-text result, e.g. $t(11)=-3.32$, $p_{\\mathrm{Holm}}=.014$, $d_z=-0.96$."""
    if not fin(r.get("p")):
        return "--"
    return (f"$t({r['df']})={t_str(r['t'])}$, $p_{{\\mathrm{{Holm}}}}{fmt_p(r['p_holm'])}$, "
            f"$d_z={num(r['dz'])}$")


def diff_str(r: dict, nd: int) -> str:
    return f"{num(r['diff'], nd)} [{num(r['ci'][0], nd)}, {num(r['ci'][1], nd)}]"


def msd(m, s, nd: int) -> str:
    return f"{num(m, nd)} ({num(s, nd)})"


def json_safe(x):
    """NaN/inf → null and numpy scalars → Python, so stats.json is valid JSON (e.g. SDs with one participant)."""
    if isinstance(x, dict):
        return {k: json_safe(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [json_safe(v) for v in x]
    if isinstance(x, np.integer):
        return int(x)
    if isinstance(x, (float, np.floating)):
        return float(x) if math.isfinite(x) else None
    return x


def write_outputs(res: dict, synthetic: bool, n: int, adir: Path, rdir: Path):
    adir.mkdir(parents=True, exist_ok=True)
    rdir.mkdir(parents=True, exist_ok=True)
    (adir / "stats.json").write_text(json.dumps(json_safe(res), indent=2, default=float, allow_nan=False))
    tt = res["ttest"]
    rows = [(dv, label, short, tt[dv], nd_for(dv)) for dv, label, short, log in MEASURES if dv in tt]

    # ---------- numbers.tex (macros; names keep the "Walk" suffix of the earlier report text) ----------
    L = ["% Generated by analysis/analyze.py — do not edit by hand.",
         f"\\newcommand{{\\DataSource}}{{{'SYNTHETIC' if synthetic else 'study data'}}}",
         f"\\newcommand{{\\IsSynthetic}}{{{1 if synthetic else 0}}}",
         f"\\newcommand{{\\NP}}{{{n}}}"]
    for dv, label, short, r, k in rows:
        L += [f"\\newcommand{{\\Mean{short}StdWalk}}{{{num(r['mean_standard'], k)}}}",
              f"\\newcommand{{\\Mean{short}WmWalk}}{{{num(r['mean_walkmode'], k)}}}",
              f"\\newcommand{{\\SD{short}StdWalk}}{{{num(r['sd_standard'], k)}}}",
              f"\\newcommand{{\\SD{short}WmWalk}}{{{num(r['sd_walkmode'], k)}}}",
              f"\\newcommand{{\\Diff{short}Walk}}{{{tx(diff_str(r, k))}}}",
              f"\\newcommand{{\\Cmp{short}Walk}}{{{cmp_str(r)}}}"]
    ds = res["detector"].get("summary", {})
    if ds.get("walkingBlocks_detectWalkPct_mean") is not None:
        L.append(f"\\newcommand{{\\DetWalkPct}}{{{ds['walkingBlocks_detectWalkPct_mean']:.0f}}}")
    if ds.get("walkingBlocks_firstWalkS_median") is not None:
        L.append(f"\\newcommand{{\\DetLatency}}{{{ds['walkingBlocks_firstWalkS_median']:.1f}}}")
    (rdir / "numbers.tex").write_text("\n".join(L) + "\n")

    # ---------- tables.tex ----------
    T = ["% Generated by analysis/analyze.py — do not edit by hand.",
         "\\newcommand{\\DescriptivesTable}{%",
         "\\begin{tabular}{@{}lrr@{}}", "\\toprule",
         "Measure & Standard & WalkMode \\\\", "\\midrule"]
    for dv, label, short, r, k in rows:
        T.append(f"{tex_escape(label)} & {tx(msd(r['mean_standard'], r['sd_standard'], k))} & "
                 f"{tx(msd(r['mean_walkmode'], r['sd_walkmode'], k))} \\\\")
    T += ["\\bottomrule", "\\end{tabular}}", ""]
    T += ["\\newcommand{\\TTestTable}{%", "\\begin{tabular}{@{}lcccccc@{}}", "\\toprule",
          "Measure & Standard & WalkMode & Difference [95\\% CI] & $t(\\mathrm{df})$ & "
          "$p_{\\mathrm{Holm}}$ & $d_z$ \\\\", "\\midrule"]
    for dv, label, short, r, k in rows:
        T.append(f"{tex_escape(label)} & {tx(msd(r['mean_standard'], r['sd_standard'], k))} & "
                 f"{tx(msd(r['mean_walkmode'], r['sd_walkmode'], k))} & {tx(diff_str(r, k))} & "
                 f"{tx(t_str(r['t']))} & {p_plain(r['p_holm'])} & {tx(num(r['dz']))} \\\\")
    T += ["\\bottomrule", "\\end{tabular}}", ""]
    T += ["\\newcommand{\\PlannedTable}{%", "\\begin{tabular}{@{}ll@{}}", "\\toprule",
          "Measure & WalkMode vs Standard (both walking) \\\\", "\\midrule"]
    for dv, label, short, r, k in rows:
        T.append(f"{tex_escape(label)} & {cmp_str(r)} \\\\")
    T += ["\\bottomrule", "\\end{tabular}}"]
    (rdir / "tables.tex").write_text("\n".join(T) + "\n")

    # ---------- summary.md: every number for the report's results section ----------
    M = []
    if synthetic:
        M += ["> **SYNTHETIC DATA — pipeline test only. These numbers are not results.**", ""]
    M += ["# WalkMode analysis summary", "",
          "Design: two conditions within subjects, both while walking: Standard vs WalkMode, order counterbalanced "
          "(odd participant numbers Standard first, even WalkMode first). One two-tailed paired t-test per measure, "
          "Holm-corrected over the three measures.", ""]
    P = res.get("participants", {})
    D = res.get("data", {})
    M += ["## Participants and data", "", f"- Participants (complete sessions): **{n}**"]
    if P:
        M += [f"- Order: {P['standardFirst']} Standard first, {P['walkmodeFirst']} WalkMode first",
              f"- Detector settings used [walk threshold, stop threshold, turn-on s, turn-off s]: {P['detectorSettings'] or 'not recorded'}",
              f"- Devices (user agents): {len(P['devices'])} distinct"] + [f"  - `{u}`" for u in P["devices"]]
    if D:
        M += [f"- Measured trials: {D['trials']}; timeouts {D['timeouts']} ({num(D['timeoutPct'], 1)}%); "
              f"skipped {D['skipped']}; restarted blocks {D['restartedBlocks']}",
              f"- Session length (Start to the end of block 2): {num(D.get('sessionMin_mean'), 0)} min on average"]
    M += ["", "## Detector behaviour during the study", ""]
    if ds:
        rng = ds.get("walkingBlocks_detectWalkPct_range")
        M += [f"- Share of block time labelled walking: {num(ds.get('walkingBlocks_detectWalkPct_mean'), 0)}% "
              f"(participant range {num(rng[0], 0) if rng else '--'}–{num(rng[1], 0) if rng else '--'}%)",
              f"- Median time from block start to first walking detection: {num(ds.get('walkingBlocks_firstWalkS_median'), 1)} s",
              f"- WalkMode blocks: detector-driven layout switches per block {num(ds.get('wmWalk_layoutSwitches_mean'), 1)}; "
              f"median touch-idle deferral {num(ds.get('wmWalk_deferMs_median'), 0)} ms",
              "- In Standard blocks the detector runs and is logged, but the layout never changes."]
    M += ["", "| Condition | % time walking detected | % time in walking layout | blocks with any detection | median onset (s) | layout switches / block | cadence (steps/min) |",
          "|---|---|---|---|---|---|---|"]
    for code, v in res["detector"].items():
        if code == "summary":
            continue
        M.append(f"| {code} | {v['detectWalkPct']:.0f} | {v['walkModePct']:.0f} | {v['blocksWithWalkDetected']}/{v['blocks']} | "
                 f"{num(v['firstWalkS_median'], 1)} | {v['layoutSwitches_mean']:.2f} | "
                 f"{round(v['cadence_spm']) if v['cadence_spm'] else '–'} |")
    M += ["", "## Paired t-tests: WalkMode vs Standard (both walking)", "",
          "M (SD) are means and SDs across participants. Completion time per participant is the geometric mean of successful "
          "trials (s); its difference is the ratio WalkMode/Standard from the test on log time. Other differences are WalkMode − Standard.", "",
          "| Measure | Standard M (SD) | WalkMode M (SD) | Difference [95% CI] | t(df) | p (Holm) | p (uncorrected) | d_z |",
          "|---|---|---|---|---|---|---|---|"]
    for dv, label, short, r, k in rows:
        M.append(f"| {label} | {msd(r['mean_standard'], r['sd_standard'], k)} | {msd(r['mean_walkmode'], r['sd_walkmode'], k)} | "
                 f"{diff_str(r, k)} | t({r['df']}) = {t_str(r['t'])} | {p_plain(r['p_holm'])} | {p_plain(r['p'])} | {num(r['dz'])} |")
    acc = res.get("tap_accuracy", {})
    M += ["", "## Errors and missed taps", ""]
    if acc:
        M.append("- Taps inside the intended target: " +
                 "; ".join(f"{c} {v['insidePct']:.0f}% of {v['taps']}" for c, v in acc.items()))
    tc = res.get("task_time_walking", {})
    if len(tc) > 1:  # with one task (the contacts list) this repeats the completion-time test above
        M += ["", "## Completion time by task", ""]
        M.append("- WalkMode vs Standard completion time by task: " +
                 "; ".join(f"{TASK_LABEL[t]} {v['changePct']:+.0f}% (ratio {v['ratio']:.2f}, t({v['n'] - 1}) = {t_str(v['t'])}, "
                           f"p {p_plain(v['p'])} uncorrected)" for t, v in tc.items()))
    (adir / "summary.md").write_text("\n".join(M) + "\n")


# =============================================================== main
def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--data", type=Path, nargs="+", default=[ROOT / "data"], help="folders or files of exported session JSON")
    ap.add_argument("--out", type=Path, default=ROOT / "analysis" / "output")
    ap.add_argument("--report-dir", type=Path, default=ROOT / "report" / "generated")
    ap.add_argument("--include-incomplete", action="store_true", help="keep sessions with fewer than 2 blocks (descriptives only)")
    ap.add_argument("--allow-mixed", action="store_true", help="allow synthetic and real sessions together")
    args = ap.parse_args()

    sessions = load_sessions(args.data, args.include_incomplete)
    if not sessions:
        sys.exit(f"No complete WalkMode sessions found in {', '.join(map(str, args.data))}.\n"
                 "Export sessions from the app into data/, or test with: python analysis/make_synthetic.py && "
                 "python analysis/analyze.py --data analysis/synthetic")
    syn = {bool(s.get("synthetic")) for s in sessions}
    if len(syn) > 1 and not args.allow_mixed:
        sys.exit("Refusing to mix SYNTHETIC and real sessions (use --allow-mixed if you really mean it).")
    synthetic = True in syn
    print(f"{len(sessions)} sessions{' (SYNTHETIC)' if synthetic else ''}: {', '.join(s['participantId'] for s in sessions)}")

    T = tidy(sessions)
    agg = aggregate(T)
    agg_task = aggregate(T, by_task=True)
    args.out.mkdir(parents=True, exist_ok=True)
    args.report_dir.mkdir(parents=True, exist_ok=True)
    for k, df in T.items():
        df.to_csv(args.out / f"{k}.csv", index=False)
    agg.to_csv(args.out / "agg.csv", index=False)
    agg_task.to_csv(args.out / "agg_by_task.csv", index=False)

    res = {"synthetic": synthetic, "n": int(agg.participant.nunique()),
           "design": "Standard vs WalkMode, both while walking; paired t-tests, Holm over measures",
           "ttest": ttests(agg), "ci": {}}
    for dv, label, short, log in MEASURES:
        if dv in res["ttest"]:
            res["ci"][dv] = within_ci(agg, dv, log).to_dict("records")
    res["by_task"] = {task: {dv: within_ci(agg_task[agg_task.task == task], dv, dv == "time_s").to_dict("records")
                             for dv in ("time_s", "errors", "misses")} for task in TASK_LABEL if (agg_task.task == task).any()}
    res["participants"] = participant_stats(T["participants"])
    res["data"] = data_stats(T)
    res["detector"] = detector_stats(T["blocks"])
    res["tap_accuracy"] = tap_accuracy(T["taps"]) if len(T["taps"]) else {}
    res["task_time_walking"] = task_time_change(agg_task)

    fig_main(agg, args.report_dir)
    fig_tasks(agg_task, args.report_dir)
    fig_taps(T["taps"], args.report_dir)
    write_outputs(res, synthetic, res["n"], args.out, args.report_dir)

    print(f"wrote tables to {args.out}/ and figures + LaTeX to {args.report_dir}/")
    print((args.out / "summary.md").read_text())


if __name__ == "__main__":
    main()
