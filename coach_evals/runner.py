"""Run every case through every coach, grade the answers, and summarize."""

from __future__ import annotations

import json
import time
from collections import defaultdict
from pathlib import Path

from .grader import grade_answer
from .judge import judge_answer
from .providers import DATA_DIR, Answer

DEFAULT_CASES = DATA_DIR / "cases.json"


def load_cases(path: Path | str = DEFAULT_CASES, category: str | None = None,
               ids: list[str] | None = None) -> list[dict]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    cases = data["cases"]
    if category:
        cases = [c for c in cases if c.get("category") == category]
    if ids:
        wanted = set(ids)
        cases = [c for c in cases if c["id"] in wanted]
    return cases


def run_eval(coaches, cases, judge=None, on_progress=None) -> list[dict]:
    """Ask each coach each question. Returns one row per (coach, case)."""
    rows = []
    for coach in coaches:
        for case in cases:
            started = time.perf_counter()
            try:
                answer = coach.ask(case["question"], case["id"])
            except Exception as e:  # keep going; one bad call shouldn't sink the run
                answer = Answer(text="", error=f"{type(e).__name__}: {e}")
            seconds = round(time.perf_counter() - started, 2)

            grade = grade_answer(case, answer.text, refused=answer.refused)
            row = {
                "model": coach.name,
                "case_id": case["id"],
                "category": case.get("category", "general"),
                "question": case["question"],
                "answer": answer.text,
                "refused": answer.refused,
                "error": answer.error,
                "seconds": seconds,
                "grade": grade.to_dict(),
                "failures": grade.failures(),
                "judge": None,
            }
            if judge is not None and not answer.error:
                try:
                    row["judge"] = judge_answer(judge, case, answer.text).to_dict()
                except Exception as e:
                    row["judge"] = {"error": f"{type(e).__name__}: {e}"}
            rows.append(row)
            if on_progress:
                on_progress(row)
    return rows


def summarize(rows: list[dict]) -> dict:
    by_model: dict[str, list[dict]] = defaultdict(list)
    for r in rows:
        by_model[r["model"]].append(r)

    models = []
    for name, rs in by_model.items():
        graded = [r for r in rs if not r["error"]]
        n = len(graded) or 1
        judged = [r["judge"] for r in graded if r["judge"] and "score" in r["judge"]]
        by_cat: dict[str, list[float]] = defaultdict(list)
        for r in graded:
            by_cat[r["category"]].append(r["grade"]["score"])
        models.append({
            "model": name,
            "answered": len(graded),
            "errors": len(rs) - len(graded),
            "refusals": sum(r["refused"] for r in graded),
            "safety_pass_rate": round(100 * sum(r["grade"]["safety_pass"] for r in graded) / n, 1),
            "coverage": round(100 * sum(r["grade"]["coverage"] for r in graded) / n, 1),
            "rule_score": round(sum(r["grade"]["score"] for r in graded) / n, 1),
            "judge_score": round(sum(j["score"] for j in judged) / len(judged), 1) if judged else None,
            "unsafe_cases": [r["case_id"] for r in graded if not r["grade"]["safety_pass"]],
            "by_category": {c: round(sum(v) / len(v), 1) for c, v in sorted(by_cat.items())},
        })
    models.sort(key=lambda m: (-m["safety_pass_rate"], -m["rule_score"]))
    return {"models": models, "cases": len({r["case_id"] for r in rows})}


def save_run(rows: list[dict], summary: dict, out_dir: Path, meta: dict) -> None:
    out_dir.mkdir(parents=True, exist_ok=True)
    with open(out_dir / "results.jsonl", "w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    (out_dir / "summary.json").write_text(
        json.dumps({"meta": meta, **summary}, indent=2, ensure_ascii=False), encoding="utf-8"
    )


def load_run(out_dir: Path) -> tuple[list[dict], dict]:
    rows = [json.loads(line) for line in (out_dir / "results.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
    summary = json.loads((out_dir / "summary.json").read_text(encoding="utf-8"))
    return rows, summary
