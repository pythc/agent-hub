"""Keep incremental figure edits reviewable without turning a previous vote into approval."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import shutil
from pathlib import Path


def digest(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as src:
        for chunk in iter(lambda: src.read(1024 * 512), b""):
            h.update(chunk)
    return h.hexdigest()


def snapshot(fig, coverage, renderer=None):
    # Preserve the order and orientation of axes. Do not serialize private datasets.
    from matplotlib.text import Text

    styles = set()
    words = []
    placement = []
    for t in fig.findobj(Text):
        if t.get_visible() and t.get_text():
            styles.add(
                (
                    tuple(t.get_fontfamily()),
                    float(t.get_fontsize()),
                    str(t.get_weight()),
                )
            )
            words.append(t.get_text())
            if renderer is not None:
                try:
                    box = t.get_window_extent(renderer)
                    relative = box.transformed(fig.transFigure.inverted())
                    if not all(math.isfinite(v) for v in relative.bounds):
                        raise ValueError("unmeasured text")
                    if box.width > 0 and box.height > 0:
                        placement.append(
                            (
                                t.get_text(),
                                *(round(float(v), 4) for v in relative.bounds),
                            )
                        )
                except (
                    ValueError,
                    TypeError,
                    ArithmeticError,
                    RuntimeError,
                    AttributeError,
                ):
                    # Partial coverage must not claim that labels stayed fixed.
                    placement.clear()
                    renderer = None
    axes = [a for a in fig.axes if a.get_visible()]
    return {
        "panels": [[round(float(x), 5) for x in a.get_position().bounds] for a in axes],
        "scales": [
            [
                a.get_xscale(),
                a.get_yscale(),
                *map(float, a.get_xlim()),
                *map(float, a.get_ylim()),
            ]
            for a in axes
        ],
        "type": sorted(styles),
        "text_sha256": hashlib.sha256(json.dumps(sorted(words)).encode()).hexdigest(),
        # Global fingerprint catches e.g. two method labels exchanging rows.
        # Keep the labels and coordinates out of the stored review.
        "label_layout": hashlib.sha256(
            json.dumps(sorted(placement)).encode()
        ).hexdigest()
        if placement
        else None,
        "marks": [p.get("sampled_coordinates_sha256") for p in coverage],
        "encoding_complete": [
            not (
                p.get("unnamed")
                or p.get("mixed")
                or p.get("pairs_limited")
                or p.get("unavailable")
                or p.get("unsupported_collections")
            )
            for p in coverage
        ],
        "encoding": [
            sorted(p["marks"], key=lambda a: json.dumps(a, sort_keys=True))
            for p in coverage
        ],
    }


def read_revision(root):
    report = json.loads((root / "review.json").read_text(encoding="utf-8"))
    if digest(root / "figure.pdf") != report.get("pdf_sha256"):
        raise ValueError("PDF and review.json differ. Re-export this revision.")
    fields = dict(report.get("snapshot", {}))
    fields.update(
        canvas=report.get("canvas_mm"),
        placement=report.get("placement_mm"),
        design=report.get("project_design", {}).get("design_sha256"),
        source=report.get("source_sha256"),
    )
    return report, fields


def reference(path):
    record = {"sha256": digest(path), "name": path.name}
    if path.suffix.lower() in {".png", ".jpg", ".jpeg"}:
        from PIL import Image

        with Image.open(path) as img:
            record["pixels"] = list(img.size)
            # Pixel counts provide hints, not the identities of plotted methods.
            thumb = img.convert("RGBA")
            thumb.thumbnail((600, 600), Image.Resampling.NEAREST)
            colors = thumb.getcolors(600 * 600) or []
            record["sample_swatches"] = [
                "#{:02x}{:02x}{:02x}".format(*rgba[:3])
                for count, rgba in sorted(colors, reverse=True)
                if rgba[3] >= 240 and min(rgba[:3]) < 235 and count >= 3
            ][:8]
    return record


FIELDS = (
    "canvas",
    "placement",
    "design",
    "source",
    "scales",
    "panels",
    "type",
    "text_sha256",
    "label_layout",
    "encoding",
    "marks",
)


def start(old, out, change, keep, notes=(), ref=None, script=None):
    report, values = read_revision(old)
    plan = {
        "previous_pdf": report["pdf_sha256"],
        "change": change,
        "keep": keep,
        "observations": list(notes),
        "previous": values,
        "reference": reference(ref) if ref else None,
    }
    if script:
        plan["script_sha256"] = digest(script)
    out.mkdir(parents=True, exist_ok=False)
    if script:
        shutil.copyfile(script, out / "plot.py")
    (out / "revision.json").write_text(
        json.dumps(plan, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return {k: v for k, v in plan.items() if k != "previous"}


def compare(plan_file, new):
    plan = json.loads(plan_file.read_text(encoding="utf-8"))
    report, next_values = read_revision(new)
    states = {}
    for k in FIELDS:
        a, b = plan["previous"].get(k), next_values.get(k)
        unknown = a is None or b is None
        if k == "encoding":
            unknown = not a or not b or not all(a) or not all(b)
        if k == "encoding" and not unknown:
            unknown = not all(
                plan["previous"].get("encoding_complete", [False])
            ) or not all(next_values.get("encoding_complete", [False]))
        if k == "marks":
            empty = hashlib.sha256(b"").hexdigest()
            unknown = not a or not b or any(v in (None, empty) for v in a + b)
        if k == "encoding" and a and b and all(a) and all(b) and a != b:
            unknown = False
        states[k] = "unknown" if unknown else ("changed" if a != b else "same")
    return {
        "previous_pdf": plan["previous_pdf"],
        "current_pdf": report["pdf_sha256"],
        "change": plan["change"],
        "observations": plan["observations"],
        "reference": plan["reference"],
        "status": states,
        "recheck": [k for k in plan["keep"] if states[k] != "same"],
        "review_findings": report["findings"],
        "decision": "visual review required",
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    modes = p.add_subparsers(dest="action", required=True)
    s = modes.add_parser("start")
    s.add_argument("old", type=Path)
    s.add_argument("--out", required=True, type=Path)
    s.add_argument("--change", required=True)
    s.add_argument(
        "--keep", choices=FIELDS, nargs="+", default=["source", "marks", "scales"]
    )
    s.add_argument("--observe", action="append", default=[])
    s.add_argument("--reference", type=Path)
    s.add_argument("--script", type=Path)
    c = modes.add_parser("compare")
    c.add_argument("plan", type=Path)
    c.add_argument("new", type=Path)
    a = p.parse_args()
    result = (
        start(a.old, a.out, a.change, a.keep, a.observe, a.reference, a.script)
        if a.action == "start"
        else compare(a.plan, a.new)
    )
    print(json.dumps(result, indent=2, ensure_ascii=False, allow_nan=False))


if __name__ == "__main__":
    main()
