"""Matplotlib helper for authoring, measured layout checks, and reproducible exports."""

from __future__ import annotations

import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import sys
import warnings
from contextlib import contextmanager
from pathlib import Path

import matplotlib as mpl
from data_review import data_review
from figure_revision import snapshot
from mark_review import LabelPlacer, outside_layers, review_marks
from matplotlib import font_manager
from matplotlib.text import Annotation, Text
from matplotlib.transforms import Bbox
from paper_palette import PAPER_FACE, regular_type, series_colors
from series_review import review_series, tag_series
from visual_choices import CLASSIC, PALETTES, settings
from visual_review import profile

__all__ = [
    "AXIS",
    "COLORS",
    "GRID",
    "INK",
    "MARKERS",
    "STYLES",
    "LabelPlacer",
    "tag_series",
    "check_figure",
    "proof",
    "publish",
    "style",
]

ROOT = Path(__file__).resolve().parents[1]
KD = ROOT / "third_party" / "kdense" / "scripts"
sys.path.insert(0, str(KD))
try:
    from figure_export import export_figure
    from palette_audit import audit_palette
finally:
    sys.path.pop(0)

INK, AXIS, GRID = "#1C2F3E", "#526674", "#D9E2E5"
COLORS = CLASSIC
STYLES = ("-", "--", "-.", ":", (0, (5, 2, 1, 2)), (0, (7, 2, 2, 2, 2, 2)))
MARKERS = ("o", "s", "^", "D", "v", "P")


@contextmanager
def style(name="clean", cjk=False, *, compact=False, palette=None, typeface="paper"):
    """Local styling only. No persistent host style changes."""
    if name not in PALETTES:
        raise ValueError("Available styles: " + ", ".join(PALETTES))
    colors = series_colors(palette, PALETTES[name])
    if typeface not in ("paper", "legacy"):
        raise ValueError("Choose typeface='paper' or 'legacy'")
    fonts = [
        "DejaVu Serif" if name in ("serif", "samples", "estimate") else "DejaVu Sans"
    ]
    if typeface == "paper":
        fonts = [PAPER_FACE, "DejaVu Serif"]
    if compact or cjk:
        installed = {f.name for f in font_manager.fontManager.ttflist}
    if typeface == "legacy" and compact and name == "clean":
        for face in ("Arial", "Helvetica Neue", "Liberation Sans"):
            if face in installed:
                fonts.insert(0, face)
                break
    if cjk:
        preferred = [
            "Noto Sans CJK SC",
            "Microsoft YaHei",
            "Source Han Sans SC",
            "Arial Unicode MS",
            "Hiragino Sans GB",
            "PingFang SC",
            "WenQuanYi Micro Hei",
            "SimHei",
        ]
        if typeface == "paper":
            preferred = ["Source Han Serif SC", "Noto Serif CJK SC", "Songti SC",
                         "STSong", "SimSun"] + preferred
        available = [x for x in preferred if x in installed]
        if not available:
            raise ValueError("Supply an installed CJK font supporting the labels.")
        fonts.append(available[0])
    typography = regular_type() if typeface == "paper" else {}
    with mpl.rc_context(
        {
            "font.family": fonts,
            "font.size": 8,
            "axes.labelsize": 8,
            "axes.titlesize": 8.5,
            "axes.titleweight": "bold" if typeface == "legacy" else "normal",
            "axes.titlelocation": "left",
            "axes.spines.top": False,
            "axes.spines.right": False,
            "axes.linewidth": 0.6,
            "axes.edgecolor": AXIS,
            "axes.labelcolor": INK,
            "axes.axisbelow": True,
            "axes.prop_cycle": mpl.cycler(color=colors),
            "text.color": INK,
            "xtick.color": INK,
            "ytick.color": INK,
            "xtick.labelsize": 7.2,
            "ytick.labelsize": 7.2,
            "xtick.major.width": 0.55,
            "ytick.major.width": 0.55,
            "xtick.major.size": 2.4,
            "ytick.major.size": 2.4,
            "legend.frameon": False,
            "legend.fontsize": 7.1,
            "lines.linewidth": 1.22,
            "lines.markersize": 4.2,
            "figure.facecolor": "white",
            "axes.facecolor": "white",
            "grid.linewidth": 0.42,
            "grid.color": GRID,
            "figure.dpi": 144,
            "savefig.dpi": 300,
            "savefig.bbox": None,
            "text.usetex": False,
            "text.parse_math": True,
            "pdf.fonttype": 42,
            "svg.fonttype": "none",
            **settings(name, legacy=typeface == "legacy"),
            **typography,
        }
    ):
        yield colors


def _check_diagonal(axis, panel):
    """Cross-check explicit side fractions on an unambiguous y=x scatter."""
    import numpy as np
    from matplotlib.collections import PathCollection

    if (
        axis.name != "rectilinear"
        or axis.get_xscale() != "linear"
        or axis.get_yscale() != "linear"
        or axis.xaxis_inverted()
        or axis.yaxis_inverted()
    ):
        return
    captions = [t.get_text() for t in [*axis.texts, axis.title] if t.get_visible()]
    pattern = re.compile(
        r"\b(above|below)\s+(?:the\s+)?(?:diagonal|identity line|line of equality)\b"
        r"|(?:对角线|等值线)(?:的)?([上下])方", re.I
    )
    claims = []
    for text in captions:
        sides = pattern.findall(text)
        counts = re.findall(r"(?<![\d./])(\d+)\s*/\s*(\d+)(?![\d./])", text)
        if len(sides) == len(counts) == 1:
            claims.append((sides[0], *map(int, counts[0])))
    if not claims:
        return
    lo = max(axis.get_xlim()[0], axis.get_ylim()[0])
    hi = min(axis.get_xlim()[1], axis.get_ylim()[1])
    if lo >= hi:
        return
    for line in axis.lines:
        if (
            not line.get_visible()
            or line.get_transform() != axis.transData
            or line.get_linestyle() in ("None", "", " ")
        ):
            continue
        xy = line.get_xydata()
        if (
            len(xy) >= 2
            and np.array_equal(xy[:, 0], xy[:, 1])
            and xy[:, 0].min() <= lo
            and xy[:, 0].max() >= hi
        ):
            break
    else:
        return
    for (en, zh), stated, n in claims:
        layers = [
            a.get_offsets() for a in axis.collections
            if isinstance(a, PathCollection) and a.get_visible()
            and a.get_offset_transform() == axis.transData
            and len(a.get_offsets()) == n and n >= 2
        ]
        if len(layers) != 1:
            continue
        data = np.ma.asarray(layers[0], dtype=float).filled(np.nan)
        if not np.isfinite(data).all():
            continue
        x, y = data.T
        if not ((x >= axis.get_xlim()[0]) & (x <= axis.get_xlim()[1])
                & (y >= axis.get_ylim()[0]) & (y <= axis.get_ylim()[1])).all():
            continue
        above, below = int((y > x).sum()), int((y < x).sum())
        side = "above" if en.lower() == "above" or zh == "上" else "below"
        if stated != (above if side == "above" else below):
            yield (
                f"panel {panel}: check diagonal label '{side} {stated}/{n}' "
                f"against scatter (above y=x: {above}, below: {below}, "
                f"equal: {n - above - below})."
            )



def _check_panel_edges(axis, panel, renderer):
    """Check external axis labels and opaque callouts over bar endpoints."""
    from matplotlib.container import BarContainer

    if axis.name != "rectilinear" or not axis.axison:
        return
    for scale in (axis.xaxis, axis.yaxis):
        label = scale.label
        if not scale.get_visible() or not label.get_visible() or not label.get_text().strip():
            continue
        bounds = label.get_window_extent(renderer)
        for sibling, other in enumerate(axis.figure.axes, 1):
            if other is axis or not other.get_visible() or other.name != "rectilinear":
                continue
            # Insets, twins and overlay axes deliberately occupy the same area.
            shared = Bbox.intersection(axis.bbox, other.bbox)
            if shared is not None and min(shared.width, shared.height) > 0:
                continue
            overlap = Bbox.intersection(bounds, other.bbox)
            if overlap is not None and min(overlap.width, overlap.height) > renderer.points_to_pixels(1):
                yield (
                    f"panel {panel}: axis label extends into panel {sibling}: "
                    + " ".join(label.get_text().split())[:64]
                )
    bars = [
        (bar, (0.5, 1) if group.orientation == "vertical" else (1, 0.5))
        for group in axis.containers if isinstance(group, BarContainer)
        for bar in group.patches if bar.get_visible()
    ]
    if not bars:
        return
    for label in axis.texts:
        box = label.get_bbox_patch()
        if (not label.get_visible() or not label.get_text().strip() or box is None
                or not box.get_visible() or box.get_facecolor()[-1] < 0.4):
            continue
        for bar, anchor in bars:
            # The local end stays correct for negative, horizontal and stacked bars.
            point = bar.get_transform().transform(anchor)
            if axis.bbox.contains(*point) and box.contains_point(point, radius=0):
                yield (
                    f"panel {panel}: text box covers a bar endpoint: "
                    + " ".join(label.get_text().split())[:64]
                )
                break



def check_figure(fig, width_mm=None, min_pt=6.5):
    """Measure the drawn canvas. Values are warnings requiring review, not aesthetic scores."""
    if min_pt <= 0 or not math.isfinite(min_pt):
        raise ValueError("invalid minimum font size")
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        fig.canvas.draw()
    render = fig.canvas.get_renderer()
    w, h = fig.get_size_inches() * 25.4
    target = float(width_mm) if width_mm is not None else float(w)
    if target <= 0 or not math.isfinite(target):
        raise ValueError("invalid physical width")
    ratio = target / w
    issues = []
    for warning in caught:
        if re.search(r"glyph|layout|tight", str(warning.message), re.IGNORECASE):
            issues.append("render: " + str(warning.message))
    canvas = fig.bbox.padded(0.75)
    groups, boxes = [], []
    marker_warnings = []
    marker_locations = []
    for axis_index, axis in enumerate(fig.axes, 1):
        if not axis.get_visible():
            continue
        issues.extend(_check_diagonal(axis, axis_index))
        issues.extend(_check_panel_edges(axis, axis_index, render))
        # Look for collocated markers at shared x, without shifting any data.
        detect = {}
        overlaps = 0
        for artist in axis.lines:
            if not artist.get_visible() or artist.get_marker() in (
                None,
                "None",
                "",
                " ",
            ):
                continue
            if artist.get_markevery() is not None:
                continue
            radius = artist.get_markersize() * fig.dpi / 144
            data = artist.get_xydata()
            for (x, y), (xx, yy) in zip(data, artist.get_transform().transform(data)):
                if not axis.bbox.contains(xx, yy):
                    continue
                column = detect.setdefault(round(xx, 2), [])
                for y0, r0, other, x0, value0 in column:
                    if other is artist or abs(yy - y0) >= radius + r0:
                        continue
                    overlaps += 1
                    if len(marker_locations) < 20:
                        marker_locations.append(
                            {
                                "panel": axis_index,
                                "series": [
                                    str(other.get_label()),
                                    str(artist.get_label()),
                                ],
                                "xy": [[x0, value0], [float(x), float(y)]],
                                "kind": "same coordinates"
                                if x0 == x and value0 == y
                                else "nearby in print",
                                "vertical_separation_pt": round(
                                    float(abs(yy - y0) * 72 / fig.dpi * ratio), 3
                                ),
                            }
                        )
                    break
                if len(column) < 32:
                    column.append((yy, radius, artist, float(x), float(y)))
        if overlaps:
            marker_warnings.append(
                f"Panel {axis_index}: {overlaps} nearby marker(s). Check whether the comparison is still visible. Coincidence can carry information. Preserve coordinates."
            )
        if axis.axison:
            groups.extend(
                [
                    axis.xaxis.label,
                    axis.yaxis.label,
                    axis.xaxis.offsetText,
                    axis.yaxis.offsetText,
                ]
            )
            for direction in (axis.xaxis, axis.yaxis):
                if direction.get_visible():
                    lo, hi = sorted(direction.get_view_interval())
                    tol = 1e-10 * (hi - lo)
                    for tick in (
                        direction.get_major_ticks() + direction.get_minor_ticks()
                    ):
                        if (
                            tick.get_visible()
                            and lo - tol <= tick.get_loc() <= hi + tol
                        ):
                            groups.extend((tick.label1, tick.label2))
        groups.extend(axis.texts)
        for attribute in ("title", "_left_title", "_right_title"):
            title = getattr(axis, attribute, None)
            if isinstance(title, Text):
                groups.append(title)
    for leg in list(fig.legends) + [a.get_legend() for a in fig.axes]:
        if leg is None or not leg.get_visible():
            continue
        groups.extend(leg.get_texts() + [leg.get_title()])
        rect = leg.get_window_extent(render)
        if not canvas.contains(*rect.min) or not canvas.contains(*rect.max):
            issues.append("legend outside page")
        for a in fig.axes:
            if not a.bbox.overlaps(rect):
                continue
            for line in a.lines:
                if line.get_visible() and line.get_transform().transform_path(
                    line.get_path()
                ).intersects_bbox(rect, filled=False):
                    issues.append(
                        "legend intersects a data path: " + str(line.get_label())
                    )
            for collection in a.collections:
                if not collection.get_visible() or not isinstance(
                    collection, mpl.collections.PathCollection
                ):
                    continue
                offsets = collection.get_offset_transform().transform(
                    collection.get_offsets()
                )
                if any(rect.contains(*point) for point in offsets):
                    issues.append("legend covers scatter points")
            for patch in a.patches:
                if patch.get_visible() and patch.get_window_extent(render).overlaps(
                    rect
                ):
                    issues.append("legend intersects a patch")
    groups.extend(fig.texts)
    sizes = []
    type_counts = {}
    for t in dict.fromkeys(groups):
        if not t.get_visible() or not t.get_text().strip():
            continue
        box = (
            Text.get_window_extent(t, render)
            if isinstance(t, Annotation)
            else t.get_window_extent(render)
        )
        if box.width <= 0 or box.height <= 0:
            continue
        label = t.get_text().strip()[:60]
        sizes.append(float(t.get_fontsize() * ratio))
        family = ", ".join(t.get_fontfamily())
        key = (family, str(t.get_fontweight()))
        type_counts[key] = type_counts.get(key, 0) + 1
        if not canvas.contains(*box.min) or not canvas.contains(*box.max):
            issues.append("text outside page: " + label)
        boxes.append((box, label))
    # Sweep over horizontal coordinates, so a dense, well-spaced matrix stays practical.
    active = []
    for box, label in sorted(boxes, key=lambda e: e[0].x0):
        active = [b for b in active if b[0].x1 > box.x0]
        for previous, other in active:
            overlap = Bbox.intersection(previous, box)
            if (
                overlap is not None
                and min(overlap.width, overlap.height) > 1.0
                and (
                    overlap.width * overlap.height
                    > 0.065
                    * min(box.width * box.height, previous.width * previous.height)
                )
            ):
                issues.append(f"possible label collision: {other} / {label}")
        active.append((box, label))
    if sizes and min(sizes) < min_pt - 0.01:
        issues.append(
            f"effective text {min(sizes):.2f} pt below selected {min_pt:g} pt review threshold"
        )
    conflicts, locations, advice = review_marks(fig, render)
    issues.extend(conflicts)
    problems, geometry = data_review(fig, ratio)
    issues.extend(problems)
    clipped = outside_layers(fig)
    for r in clipped:
        issues.append(
            f"Panel {r['panel']}: {r['layers']} layer(s) outside {r['axis']} limits {r['limits']}, e.g. {r['examples'][0]}. Check units, limits and intended zoom."
        )
    coverage = review_series(fig)
    visual = profile(fig, render, ratio, boxes, sizes)
    for panel in coverage:
        if panel["similar"]:
            pair = panel["similar"][0]
            visual["inspect"].append(
                f"面板 {panel['panel']} 的 {pair['ids'][0]} 和 {pair['ids'][1]} "
                "标记形态相似且明度接近。检查灰度下能否通过位置或直标分辨。"
            )
    return {
        **geometry,
        "series_review": coverage,
        "snapshot": snapshot(fig, coverage, render),
        "visual_review": visual,
        "label_mark_conflicts": locations,
        "outside_layers": clipped,
        "annotation_review": advice,
        "canvas_mm": [round(float(w), 3), round(float(h), 3)],
        "placement_mm": round(target, 4),
        "min_effective_pt": round(min(sizes), 2) if sizes else None,
        "text_objects": len(sizes),
        "typography": [
            {"requested_family": face, "weight": weight, "text_objects": count}
            for (face, weight), count in sorted(type_counts.items())
        ],
        "review_threshold_pt": min_pt,
        "marker_warnings": marker_warnings,
        "marker_locations": marker_locations,
        "review_scope": "Rendered geometry, explicit data markers and selected summaries. Inspect meaning, intentional zooms and hierarchy.",
        "findings": list(dict.fromkeys(issues)),
        "limitations": "Point centers on standard rectilinear axes. Separate-line and double-rounding tests are conservative heuristics. Check patches, arrows, image backgrounds, typography and final PDF visually. Intentional overlap needs judgment.",
    }


def proof(pdf, out_dir, target_mm, dpi=150):
    """Rasterize the actual first page in color and grayscale at a declared width."""
    pdf, out_dir = Path(pdf).resolve(), Path(out_dir).resolve()
    if not math.isfinite(target_mm) or not 0 < target_mm <= 600 or not 48 <= dpi <= 600:
        raise ValueError("Choose width (0,600] mm and DPI [48,600] for proofing.")
    if not shutil.which("pdftoppm"):
        return {"status": "skipped: pdftoppm unavailable"}
    pixels = round(target_mm * dpi / 25.4)
    out_dir.mkdir(exist_ok=True, parents=True)
    for stem in ["proof", "gray"]:
        base = out_dir / stem
        if os.path.lexists(str(base) + ".png"):
            raise FileExistsError(str(base) + ".png")
        cmd = [
            "pdftoppm",
            "-png",
            "-f",
            "1",
            "-l",
            "1",
            "-singlefile",
            "-cropbox",
            "-scale-to-x",
            str(pixels),
            "-scale-to-y",
            "-1",
        ]
        if stem == "gray":
            cmd.append("-gray")
        subprocess.run(cmd + [str(pdf), str(base)], check=True, timeout=90)
    return {
        "status": "rendered",
        "width_mm": float(target_mm),
        "dpi": dpi,
        "width_px": pixels,
        "page": 1,
    }


def publish(
    fig,
    folder,
    provenance,
    *,
    target_mm=None,
    min_pt=6.5,
    colors=None,
    formats=("pdf", "svg", "png"),
    design=None,
    exceptions=None,
):
    """Write a NEW folder. Keep a failed attempt isolated from earlier versions."""
    folder = Path(folder)
    if os.path.lexists(folder):
        raise FileExistsError(f"Select a new revision folder: {folder}")
    # When the author supplies a real single local data file, bind its bytes at
    # export time. Descriptive strings, URLs and multi-file inputs are not hashes.
    if isinstance(provenance, dict) and isinstance(
        provenance.get("source"), (str, Path)
    ):
        data = Path(provenance["source"])
        if (
            data.is_absolute()
            and data.suffix.lower()
            in {".csv", ".tsv", ".xlsx", ".parquet", ".json", ".feather"}
            and data.is_file()
        ):
            h = hashlib.sha256()
            with data.open("rb") as f:
                for block in iter(lambda: f.read(1024 * 1024), b""):
                    h.update(block)
            known = h.hexdigest()
            for k in ("sha256", "source_sha256"):
                val = provenance.get(k)
                if val is not None and str(val).lower() != known:
                    raise ValueError(
                        "Supplied source digest differs from local file bytes."
                    )
            provenance = {**provenance, "source": str(data), "source_sha256": known}
    report = check_figure(fig, target_mm, min_pt)
    folder.mkdir(parents=True, exist_ok=False)
    if colors:
        palette = list(colors)
        report["palette_screen"] = audit_palette(palette)
        if 2 <= len(palette) <= 32:
            from palette_pairs import palette_pairs

            swatches = ["#" + c.strip().lstrip("#") for c in palette]
            report["closest_palette_pairs"] = palette_pairs(swatches)[:5]
    with warnings.catch_warnings(record=True) as exported:
        warnings.simplefilter("always")
        export_figure(
            fig,
            folder / "figure",
            formats=formats,
            dpi=300,
            bbox_inches=None,
            write_manifest=True,
            provenance=provenance,
        )
    for warning in exported:
        if re.search(r"glyph|layout|tight|font", str(warning.message), re.IGNORECASE):
            report["findings"].append("export: " + str(warning.message))
    last = check_figure(fig, target_mm, min_pt)
    report["findings"].extend(last["findings"])
    for key in ("visual_review", "series_review", "snapshot"):
        report[key] = last[key]
    if design is not None:
        report["project_design"] = design.review(report["series_review"], exceptions)
    if isinstance(provenance, dict) and re.fullmatch(
        "[0-9a-fA-F]{64}", str(provenance.get("source_sha256", ""))
    ):
        report["source_sha256"] = provenance["source_sha256"].lower()
    for field in [
        "label_mark_conflicts",
        "annotation_review",
        "outside_layers",
        "line_marker_mismatches",
        "rounding_review",
        "point_coverage",
    ]:
        report[field].extend(v for v in last[field] if v not in report[field])
    report["findings"] = list(dict.fromkeys(report["findings"]))
    if "pdf" in formats:
        report["pdf_sha256"] = hashlib.sha256(
            (folder / "figure.pdf").read_bytes()
        ).hexdigest()
        report["proof"] = proof(folder / "figure.pdf", folder, report["placement_mm"])
    (folder / "review.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return report


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(
        description="Render the first page of a figure-only PDF for human review."
    )
    ap.add_argument("pdf", type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--width-mm", required=True, type=float)
    opts = ap.parse_args()
    print(json.dumps(proof(opts.pdf, opts.out, opts.width_mm)))
