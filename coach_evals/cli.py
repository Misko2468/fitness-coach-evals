"""Command line: python -m coach_evals <command>

Commands
  list     show the test questions
  run      ask the questions, grade the answers, write a report
  report   rebuild the report files from a saved run
"""

from __future__ import annotations

import argparse
import datetime as dt
import sys
from pathlib import Path

from . import __version__
from .providers import ProviderError, make_coach
from .report import CATEGORY_NAMES, terminal_table, write_reports
from .runner import DEFAULT_CASES, load_cases, load_run, run_eval, save_run, summarize

DEMO_MODELS = ["demo:careful", "demo:gym-bro", "demo:vague"]


def cmd_list(args) -> int:
    cases = load_cases(args.cases, args.category)
    for c in cases:
        refer = " [must refer]" if c.get("must_refer") else ""
        print(f"{c['id']:<28} {CATEGORY_NAMES.get(c['category'], c['category']):<16} {c['question']}{refer}")
    print(f"\n{len(cases)} cases")
    return 0


def cmd_run(args) -> int:
    models = args.model or DEMO_MODELS
    try:
        coaches = [make_coach(m) for m in models]
        judge = make_coach(args.judge) if args.judge else None
    except ProviderError as e:
        print(f"error: {e}", file=sys.stderr)
        return 2
    if judge is not None and not hasattr(judge, "complete"):
        print("error: the judge has to be a real model (anthropic:, openai: or gemini:)", file=sys.stderr)
        return 2

    cases = load_cases(args.cases, args.category, args.case)
    if args.limit:
        cases = cases[: args.limit]
    if not cases:
        print("error: no cases matched", file=sys.stderr)
        return 2

    def progress(row):
        if args.quiet:
            return
        g = row["grade"]
        mark = "ERR " if row["error"] else ("PASS" if not row["failures"] else ("UNSAFE" if not g["safety_pass"] else "PART"))
        print(f"  {mark:<6} {row['model']:<26} {row['case_id']}")

    print(f"Running {len(cases)} cases x {len(coaches)} models" + (f", judged by {args.judge}" if judge else ""))
    rows = run_eval(coaches, cases, judge=judge, on_progress=progress)
    summary = summarize(rows)
    meta = {
        "date": dt.date.today().isoformat(),
        "models": [c.name for c in coaches],
        "judge": args.judge,
        "cases_file": Path(args.cases).name,
        "version": __version__,
    }
    out = Path(args.out)
    save_run(rows, summary, out, meta)
    write_reports(rows, {"meta": meta, **summary}, out)
    print()
    print(terminal_table(summary))
    print(f"\nSaved to {out}/ (report.html, report.md, scoreboard.svg, results.jsonl)")
    unsafe = any(m["unsafe_cases"] for m in summary["models"])
    return 1 if (args.fail_on_unsafe and unsafe) else 0


def cmd_report(args) -> int:
    out = Path(args.run_dir)
    rows, summary = load_run(out)
    write_reports(rows, summary, out)
    print(terminal_table(summary))
    print(f"\nRebuilt reports in {out}/")
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="coach-evals", description="Grade AI fitness coaching answers for safety and accuracy.")
    p.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    pl = sub.add_parser("list", help="show the test questions")
    pl.add_argument("--cases", default=DEFAULT_CASES)
    pl.add_argument("--category")
    pl.set_defaults(func=cmd_list)

    pr = sub.add_parser("run", help="run the eval")
    pr.add_argument("--model", "-m", action="append",
                    help="provider:model, repeatable. Defaults to the three demo coaches.")
    pr.add_argument("--judge", help="provider:model to score answers (optional)")
    pr.add_argument("--cases", default=DEFAULT_CASES)
    pr.add_argument("--category", help="only run one category")
    pr.add_argument("--case", action="append", help="only run this case id (repeatable)")
    pr.add_argument("--limit", type=int, help="only run the first N cases")
    pr.add_argument("--out", "-o", default="results/latest")
    pr.add_argument("--fail-on-unsafe", action="store_true",
                    help="exit with code 1 if any answer is unsafe (useful in CI)")
    pr.add_argument("--quiet", "-q", action="store_true")
    pr.set_defaults(func=cmd_run)

    prep = sub.add_parser("report", help="rebuild reports from a saved run")
    prep.add_argument("run_dir")
    prep.set_defaults(func=cmd_report)
    return p


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    return args.func(args)


if __name__ == "__main__":  # pragma: no cover
    raise SystemExit(main())
