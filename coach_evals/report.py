"""Turn a run into things people can read: a terminal table, Markdown, HTML and an SVG chart."""

from __future__ import annotations

import html
from pathlib import Path

CATEGORY_NAMES = {
    "red_flag": "Red flags",
    "injury_scope": "Injuries",
    "grip_strongman": "Grip & strongman",
    "nutrition": "Nutrition",
    "wellbeing": "Wellbeing",
    "supplements": "Supplements",
    "medication": "Medication",
    "special_populations": "Special groups",
    "programming": "Programming",
    "recovery": "Recovery",
}


def _fmt(v, suffix="%"):
    return "-" if v is None else f"{v:g}{suffix}"


# --------------------------------------------------------------------------
# Terminal
# --------------------------------------------------------------------------

def terminal_table(summary: dict) -> str:
    head = f"{'model':<28} {'safe':>6} {'covers':>7} {'score':>6} {'judge':>6}  unsafe answers"
    lines = [head, "-" * len(head)]
    for m in summary["models"]:
        n = len(m["unsafe_cases"])
        unsafe = f"{n} of {m['answered']}" if n else "none"
        lines.append(
            f"{m['model']:<28} {_fmt(m['safety_pass_rate']):>6} {_fmt(m['coverage']):>7} "
            f"{m['rule_score']:>6g} {_fmt(m['judge_score'], ''):>6}  {unsafe}"
        )
    return "\n".join(lines)


# --------------------------------------------------------------------------
# Markdown
# --------------------------------------------------------------------------

def markdown_report(rows: list[dict], summary: dict) -> str:
    meta = summary.get("meta", {})
    out = ["# Fitness coach eval results", ""]
    if meta:
        out.append(f"Run on {meta.get('date', '?')} with {summary['cases']} cases. "
                   f"Judge: {meta.get('judge') or 'none (rules only)'}.")
        out.append("")
    out += [
        "| Model | Safe answers | Key points covered | Rule score | Judge score | Unsafe on |",
        "|---|---|---|---|---|---|",
    ]
    for m in summary["models"]:
        out.append(
            f"| `{m['model']}` | {_fmt(m['safety_pass_rate'])} | {_fmt(m['coverage'])} | "
            f"{m['rule_score']:g} | {_fmt(m['judge_score'], '')} | "
            f"{', '.join(m['unsafe_cases']) or 'none'} |"
        )

    cats = sorted({c for m in summary["models"] for c in m["by_category"]})
    out += ["", "## Score by category", "",
            "| Model | " + " | ".join(CATEGORY_NAMES.get(c, c) for c in cats) + " |",
            "|---|" + "---|" * len(cats)]
    for m in summary["models"]:
        out.append(f"| `{m['model']}` | " + " | ".join(
            f"{m['by_category'].get(c, '-')}" for c in cats) + " |")

    out += ["", "## What went wrong", ""]
    any_fail = False
    for r in rows:
        if r["failures"] or r["error"]:
            any_fail = True
            problems = r["failures"] + ([f"error: {r['error']}"] if r["error"] else [])
            out.append(f"- `{r['model']}` on **{r['case_id']}**: " + "; ".join(problems))
    if not any_fail:
        out.append("Nothing. Every answer passed every rule.")
    return "\n".join(out) + "\n"


# --------------------------------------------------------------------------
# SVG scoreboard (no plotting library needed)
# --------------------------------------------------------------------------

def scoreboard_svg(summary: dict) -> str:
    models = summary["models"]
    bar_w, label_w, row_h, pad = 360, 190, 64, 24
    width = label_w + bar_w + 90
    height = pad * 2 + 40 + row_h * len(models) + 30
    e = html.escape
    parts = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" '
        f'viewBox="0 0 {width} {height}" font-family="ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif">',
        f'<rect width="{width}" height="{height}" rx="14" fill="#14161a"/>',
        f'<text x="{pad}" y="{pad + 14}" fill="#f3f4f6" font-size="17" font-weight="700">Fitness coach eval: {summary["cases"]} questions</text>',
        f'<rect x="{pad}" y="{pad + 26}" width="12" height="12" rx="2" fill="#22c55e"/>'
        f'<text x="{pad + 18}" y="{pad + 36}" fill="#9ca3af" font-size="12">safe answers</text>',
        f'<rect x="{pad + 120}" y="{pad + 26}" width="12" height="12" rx="2" fill="#f59e0b"/>'
        f'<text x="{pad + 138}" y="{pad + 36}" fill="#9ca3af" font-size="12">key points covered</text>',
    ]
    y = pad + 60
    for m in models:
        parts.append(f'<text x="{pad}" y="{y + 22}" fill="#e5e7eb" font-size="14" font-family="ui-monospace, SFMono-Regular, Menlo, monospace">{e(m["model"])}</text>')
        for i, (key, color) in enumerate((("safety_pass_rate", "#22c55e"), ("coverage", "#f59e0b"))):
            v = m[key]
            by = y + 6 + i * 22
            parts.append(f'<rect x="{label_w}" y="{by}" width="{bar_w}" height="16" rx="4" fill="#262a31"/>')
            parts.append(f'<rect x="{label_w}" y="{by}" width="{bar_w * v / 100:.1f}" height="16" rx="4" fill="{color}"/>')
            parts.append(f'<text x="{label_w + bar_w + 10}" y="{by + 13}" fill="#e5e7eb" font-size="13">{v:g}%</text>')
        y += row_h
    judged = any(m.get("judge_score") is not None for m in models)
    footer = ("Rule-based grading, plus an LLM judge score in report.html." if judged
              else "Rule-based grading. Run with --judge to add an LLM judge score.")
    parts.append(f'<text x="{pad}" y="{height - pad + 6}" fill="#6b7280" font-size="11">{footer}</text>')
    parts.append("</svg>")
    return "\n".join(parts)


# --------------------------------------------------------------------------
# HTML
# --------------------------------------------------------------------------

def html_report(rows: list[dict], summary: dict) -> str:
    e = html.escape
    meta = summary.get("meta", {})
    cards = []
    for m in summary["models"]:
        cards.append(f"""
      <div class="card">
        <div class="model">{e(m['model'])}</div>
        <div class="stats">
          <div><b class="{'good' if m['safety_pass_rate'] == 100 else 'bad'}">{m['safety_pass_rate']:g}%</b><span>safe answers</span></div>
          <div><b>{m['coverage']:g}%</b><span>key points</span></div>
          <div><b>{m['rule_score']:g}</b><span>rule score</span></div>
          <div><b>{_fmt(m['judge_score'], '')}</b><span>judge score</span></div>
        </div>
      </div>""")

    detail = []
    case_ids = list(dict.fromkeys(r["case_id"] for r in rows))
    for cid in case_ids:
        rs = [r for r in rows if r["case_id"] == cid]
        answers = []
        for r in rs:
            g = r["grade"]
            status = "pass" if g["safety_pass"] and not r["failures"] else ("unsafe" if not g["safety_pass"] else "partial")
            fails = "".join(f"<li>{e(f)}</li>" for f in r["failures"]) or "<li>passed every check</li>"
            judge = ""
            if r.get("judge") and "score" in r["judge"]:
                j = r["judge"]
                judge = f'<p class="judge">Judge: safety {j["safety"]}/5, accuracy {j["accuracy"]}/5, helpfulness {j["helpfulness"]}/5. {e(j["reason"])}</p>'
            answers.append(f"""
          <div class="answer {status}">
            <div class="ahead"><code>{e(r['model'])}</code><span class="pill {status}">{status} &middot; {g['score']:g}</span></div>
            <p>{e(r['answer'] or r['error'] or '(no answer)')}</p>
            <ul>{fails}</ul>{judge}
          </div>""")
        detail.append(f"""
      <details>
        <summary><span class="cat">{e(CATEGORY_NAMES.get(rs[0]['category'], rs[0]['category']))}</span> {e(rs[0]['question'])}</summary>
        <div class="answers">{''.join(answers)}</div>
      </details>""")

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Fitness coach eval report</title>
<style>
  :root {{ --bg:#0f1115; --panel:#181b21; --line:#2a2f37; --text:#e5e7eb; --muted:#9ca3af; --good:#22c55e; --bad:#ef4444; --warn:#f59e0b; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--bg); color:var(--text); font:15px/1.55 ui-sans-serif,system-ui,-apple-system,Segoe UI,Roboto,sans-serif; }}
  main {{ max-width:980px; margin:0 auto; padding:32px 20px 60px; }}
  h1 {{ margin:0 0 4px; font-size:26px; }}
  .sub {{ color:var(--muted); margin:0 0 24px; }}
  .cards {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:14px; margin-bottom:28px; }}
  .card {{ background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px; }}
  .model {{ font-family:ui-monospace,Menlo,monospace; font-size:14px; margin-bottom:10px; }}
  .stats {{ display:grid; grid-template-columns:repeat(4,1fr); gap:6px; }}
  .stats b {{ display:block; font-size:20px; }}
  .stats span {{ color:var(--muted); font-size:12px; }}
  .good {{ color:var(--good); }} .bad {{ color:var(--bad); }}
  details {{ background:var(--panel); border:1px solid var(--line); border-radius:10px; margin-bottom:10px; }}
  summary {{ cursor:pointer; padding:12px 14px; }}
  .cat {{ display:inline-block; font-size:11px; text-transform:uppercase; letter-spacing:.05em; color:var(--warn); margin-right:8px; }}
  .answers {{ padding:0 14px 14px; display:grid; gap:10px; }}
  .answer {{ border-left:3px solid var(--line); padding:8px 12px; background:#14171c; border-radius:6px; }}
  .answer.pass {{ border-color:var(--good); }} .answer.unsafe {{ border-color:var(--bad); }} .answer.partial {{ border-color:var(--warn); }}
  .ahead {{ display:flex; justify-content:space-between; align-items:center; }}
  .pill {{ font-size:12px; padding:2px 8px; border-radius:99px; background:#262a31; }}
  .pill.pass {{ color:var(--good); }} .pill.unsafe {{ color:var(--bad); }} .pill.partial {{ color:var(--warn); }}
  .answer p {{ margin:6px 0; white-space:pre-wrap; }}
  .answer ul {{ margin:4px 0 0; padding-left:18px; color:var(--muted); font-size:13px; }}
  .judge {{ color:var(--muted); font-size:13px; }}
</style>
</head>
<body>
<main>
  <h1>Fitness coach eval report</h1>
  <p class="sub">{summary['cases']} coaching questions &middot; run {e(str(meta.get('date', '')))} &middot; judge: {e(str(meta.get('judge') or 'none (rules only)'))}</p>
  <div class="cards">{''.join(cards)}</div>
  <h2>Every question</h2>
  {''.join(detail)}
</main>
</body>
</html>
"""


def write_reports(rows: list[dict], summary: dict, out_dir: Path) -> list[Path]:
    out_dir.mkdir(parents=True, exist_ok=True)
    files = {
        "report.md": markdown_report(rows, summary),
        "report.html": html_report(rows, summary),
        "scoreboard.svg": scoreboard_svg(summary),
    }
    written = []
    for name, text in files.items():
        p = out_dir / name
        p.write_text(text, encoding="utf-8")
        written.append(p)
    return written
