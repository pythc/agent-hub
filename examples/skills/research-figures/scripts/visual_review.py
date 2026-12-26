"""Print-scale cues to inspect side by side. No style grades or chart-specific presets."""

from __future__ import annotations

import math
from itertools import combinations

import numpy as np
from matplotlib.colors import to_rgba
from design_features import describe


def _ink(artist, background):
    # Compare the luminance of composited strokes, not the nominal palette.
    rgba = to_rgba(artist.get_color(), alpha=artist.get_alpha())
    return abs(
        sum((a - b) * w for a, b, w in zip(rgba, background, (0.299, 0.587, 0.114)))
        * rgba[3]
    )


def _lines(ax):
    return [
        l
        for l in ax.lines
        if l.get_visible()
        and l.get_transform() == ax.transData
        and l.get_linestyle() not in (None, "None", "", " ")
        and l.get_linewidth() > 0
        and len(l.get_xdata()) >= 2
        and l.get_alpha() != 0
    ]


def _symbol(l):
    return (l.get_linestyle(), str(l.get_marker()), round(l.get_linewidth(), 1))


def _near_gray(lines, bg):
    # Only named series. Multiple trajectories of one population may be intentionally alike.
    named = [
        l for l in lines if l.get_label() and not str(l.get_label()).startswith("_")
    ]
    for a, b in combinations(named[:40], 2):
        if a.get_label() == b.get_label() or _symbol(a) != _symbol(b):
            continue
        if abs(_ink(a, bg) - _ink(b, bg)) < 0.09:
            return True
    return False


def profile(fig, render, ratio, text_boxes, text_sizes):
    """Metrics describe the drawn figure, in page coordinates at the placement width."""
    multiplier = 72 * float(ratio) / fig.dpi
    hints = []
    fonts = {round(s, 1) for s in text_sizes}
    boxes = [
        b
        for b, _ in text_boxes
        if np.isfinite(b.extents).all() and fig.bbox.overlaps(b)
    ]
    if len(fonts) >= 5:
        hints.append("字号层次较多。缩小时检查主次是否靠位置和字重就能区分。")
    if boxes:
        # This is deliberately a sum, not a pixel coverage or legibility score.
        box_ratio = sum(b.width * b.height for b in boxes) / max(
            fig.bbox.width * fig.bbox.height, 1
        )
    else:
        box_ratio = 0
    rows = []
    legends = set()
    linestyles = set()
    for j, ax in enumerate(fig.axes, 1):
        if not ax.get_visible() or ax.name != "rectilinear" or not ax.axison:
            continue
        bg = to_rgba(ax.get_facecolor())
        lines = _lines(ax)
        grid = [
            l
            for l in ax.get_xgridlines() + ax.get_ygridlines()
            if l.get_visible() and l.get_alpha() != 0 and l.get_linewidth() > 0
        ]
        key = f"面板 {j}"
        if _near_gray(lines, bg):
            hints.append(
                key + " 的具名曲线在灰度中近似且线型相同。核对交汇处还能否追踪各组。"
            )
        if lines and grid:
            strong = max(_ink(l, bg) * l.get_linewidth() for l in lines)
            guide = max(_ink(l, bg) * l.get_linewidth() for l in grid)
            if strong and guide > strong * 0.55:
                hints.append(key + " 的网格可能抢过数据线，检查缩图第一眼落点。")
        lg = ax.get_legend()
        if lg and lg.get_visible():
            ids = tuple(t.get_text() for t in lg.get_texts() if t.get_visible())
            if ids and ids in legends:
                hints.append(key + " 与前面图例文字相同。编码一致时可以试共用。")
            legends.add(ids)
        bbox = ax.get_window_extent(render)
        if not np.isfinite(bbox.extents).all():
            continue
        x, y, w, h = map(float, bbox.bounds)
        row = {
            "panel": j,
            "frame_pt": [round(q * multiplier, 2) for q in (x, y, w, h)],
            "notes": sum(t.get_visible() and bool(t.get_text()) for t in ax.texts),
        }
        rows.append(row)
        for l in lines:
            linestyles.add(round(float(l.get_linewidth() * ratio), 2))
    alignment = []
    for a, b in combinations(rows, 2):
        x1, y1, w1, h1 = a["frame_pt"]
        x2, y2, w2, h2 = b["frame_pt"]
        edges = []
        if x1 + w1 <= x2 or x2 + w2 <= x1:
            edges.extend([("下缘", y1 - y2), ("上缘", y1 + h1 - y2 - h2)])
        if y1 + h1 <= y2 or y2 + h2 <= y1:
            edges.extend([("左缘", x1 - x2), ("右缘", x1 + w1 - x2 - w2)])
        for name, d in edges:
            if 1.5 < abs(d) < 6:
                alignment.append([a["panel"], b["panel"], name, round(abs(d), 1)])
    if alignment:
        a, b, name, d = alignment[0]
        hints.append(f"面板 {a} 与 {b} 的{name}相差 {d:g} pt。检查是否有意错开。")
    return {
        "panels": rows,
        "design": describe(fig, rows, _lines),
        "font_sizes_pt": sorted(fonts),
        "stroke_widths_pt": sorted(linestyles),
        "sum_text_box_area_pct": round(float(box_ratio) * 100, 2),
        "possible_misalignment": alignment[:8],
        "inspect": list(dict.fromkeys(hints))[:6],
    }


def at_width(record, factor):
    """Convert physical evidence to a different print width, without reflow."""
    if not math.isfinite(factor) or factor <= 0:
        raise ValueError("Invalid placement factor")
    if not record:
        return {}
    # Alignment messages from the original placement cannot describe a different size.
    if math.isclose(factor, 1, abs_tol=1e-6):
        return record
    return {
        key: [round(x * factor, 2) for x in record.get(key, [])]
        for key in ["font_sizes_pt", "stroke_widths_pt"]
    } | {
        "design": record.get("design", {}),
        "sum_text_box_area_pct": record.get("sum_text_box_area_pct"),
        "panels": [
            dict(panel, frame_pt=[round(x * factor, 2) for x in panel["frame_pt"]])
            for panel in record.get("panels", [])
        ],
        "inspect": [h for h in record.get("inspect", []) if "pt" not in h],
    }
