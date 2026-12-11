"""Build docs/demo.svg: an animated "terminal" showing a demo run.

Usage: python scripts/make_demo_svg.py
It runs the real demo eval and replays its output, so the picture can't drift
from what the tool actually prints.
"""

import contextlib
import html
import io
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from coach_evals.cli import main  # noqa: E402

COMMAND = "python -m coach_evals run"
SHOW_PROGRESS = 6  # progress lines to show before skipping ahead


def capture() -> list[str]:
    buf = io.StringIO()
    with tempfile.TemporaryDirectory() as tmp, contextlib.redirect_stdout(buf):
        main(["run", "-o", tmp])
    lines = buf.getvalue().rstrip("\n").splitlines()
    lines[-1] = "Saved to results/latest/ (report.html, report.md, scoreboard.svg, results.jsonl)"
    progress = [l for l in lines if l.startswith("  ")]
    rest = [l for l in lines if not l.startswith("  ")]
    unsafe = [l for l in progress if "UNSAFE" in l][:3]
    picked = progress[:SHOW_PROGRESS - 3] + ["  ..."] + unsafe + ["  ..."]
    return [rest[0]] + picked + rest[1:]


def color(line: str) -> str:
    e = html.escape(line)
    for word, c in (("PASS", "#22c55e"), ("UNSAFE", "#ef4444"), ("PART", "#f59e0b")):
        e = e.replace(word, f'<tspan fill="{c}">{word}</tspan>', 1)
    return e


def build(lines: list[str]) -> str:
    lh, pad, top = 19, 18, 44
    width = 760
    height = top + lh * (len(lines) + 1) + pad
    out = [
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
        "<style>",
        "text{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,'DejaVu Sans Mono',monospace;font-size:13px;fill:#d1d5db;white-space:pre}",
        ".l{opacity:0;animation:show .01s forwards}",
        "@keyframes show{to{opacity:1}}",
        "@keyframes type{from{width:0}to{width:%dpx}}" % (len(COMMAND) * 8 + 10),
        "</style>",
        f'<rect width="{width}" height="{height}" rx="10" fill="#0d1117"/>',
        '<circle cx="20" cy="18" r="6" fill="#ff5f56"/><circle cx="40" cy="18" r="6" fill="#ffbd2e"/><circle cx="60" cy="18" r="6" fill="#27c93f"/>',
        f'<clipPath id="c"><rect x="{pad}" y="{top - 14}" height="20" width="0" style="animation:type 1.2s steps({len(COMMAND)}) .3s forwards"/></clipPath>',
        f'<text x="{pad}" y="{top}"><tspan fill="#22c55e">$</tspan></text>',
        f'<text x="{pad + 16}" y="{top}" clip-path="url(#c)" fill="#f9fafb">{html.escape(COMMAND)}</text>',
    ]
    t = 1.8
    for i, line in enumerate(lines):
        y = top + lh * (i + 1)
        out.append(f'<text class="l" xml:space="preserve" x="{pad}" y="{y}" style="animation-delay:{t:.2f}s">{color(line)}</text>')
        t += 0.35 if line.startswith("  ") else 0.2
    out.append("</svg>")
    return "\n".join(out)


if __name__ == "__main__":
    target = ROOT / "docs" / "demo.svg"
    target.write_text(build(capture()), encoding="utf-8")
    print(f"wrote {target}")
