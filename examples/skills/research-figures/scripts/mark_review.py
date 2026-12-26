"""Screen the visible ink of curves and point layers against label rectangles."""

from __future__ import annotations

import math
import re
from collections import Counter

import numpy as np
from matplotlib.backends.backend_agg import RendererAgg
from matplotlib.collections import LineCollection, PathCollection
from matplotlib.lines import Line2D
from matplotlib.text import Text


def _paint(fig):
    """New transparent buffers, leaving visible artists, scales and z order intact."""
    w, h = (int(x) for x in fig.bbox.size)
    if w * h > 28_000_000:
        raise ValueError(
            "Canvas too large for mark masks. Check at publication size with figure DPI around 144, separate from export DPI."
        )
    for name in ("stroke", "point"):
        layer = RendererAgg(w, h, fig.dpi)
        layer.clear()
        for ax in fig.axes:
            if not ax.get_visible():
                continue
            artists = (
                (
                    *ax.lines,
                    *(c for c in ax.collections if isinstance(c, LineCollection)),
                )
                if name == "stroke"
                else (c for c in ax.collections if isinstance(c, PathCollection))
            )
            for artist in artists:
                if artist.get_visible():
                    artist.draw(layer)
        # Agg starts at the top left, display coordinates at the bottom left.
        yield name, np.asarray(layer.buffer_rgba())[::-1, :, 3].copy()


def _hits(masks, box):
    if not np.isfinite(box.extents).all():
        return []
    kinds = []
    for name, ink in masks.items():
        h, w = ink.shape
        l, b = max(0, math.floor(box.x0)), max(0, math.floor(box.y0))
        r, t = min(w, math.ceil(box.x1)), min(h, math.ceil(box.y1))
        if l >= r or t <= b:
            continue
        # Ignore isolated anti-aliasing specks. Even pale context dots can obscure a label.
        if np.count_nonzero(ink[b:t, l:r] >= 10) >= 2:
            kinds.append(name)
    return kinds


def text_box(t, renderer):
    # Annotation.get_window_extent includes the leader, which ends on a data point by design.
    return Text.get_window_extent(t, renderer)


def outside_layers(fig):
    """Flag entire clipped layers. A partly cropped zoom can be intentional."""
    found = []
    for idx, ax in enumerate(fig.axes, 1):
        if not ax.get_visible() or ax.name != "rectilinear":
            continue
        for dim, limits in enumerate((ax.get_xlim(), ax.get_ylim())):
            lo, hi = sorted(limits)
            groups = []
            for layer in (*ax.lines, *ax.collections):
                if (
                    not (layer.get_visible() and layer.get_clip_on())
                    or layer.get_alpha() is not None
                    and np.all(np.asarray(layer.get_alpha()) == 0)
                ):
                    continue
                if isinstance(layer, Line2D) and layer.get_transform() == ax.transData:
                    xy = layer.get_xydata()
                elif (
                    isinstance(layer, PathCollection)
                    and layer.get_offset_transform() == ax.transData
                ):
                    xy = np.ma.asarray(layer.get_offsets(), dtype=float).filled(np.nan)
                elif (
                    isinstance(layer, LineCollection)
                    and layer.get_transform() == ax.transData
                ):
                    parts = layer.get_segments()
                    if not parts:
                        continue
                    xy = np.concatenate(
                        [np.asarray(part).reshape((-1, 2)) for part in parts]
                    )
                else:
                    continue
                if not xy.size:
                    continue
                vals = xy[:, dim]
                vals = vals[np.isfinite(vals)]
                if not len(vals):
                    continue
                if vals.min() > hi or vals.max() < lo:
                    groups.append((float(vals.min()), float(vals.max())))
            if groups:
                found.append(
                    {
                        "panel": idx,
                        "axis": "xy"[dim],
                        "limits": [float(lo), float(hi)],
                        "layers": len(groups),
                        "examples": groups[:3],
                    }
                )
    return found


def review_marks(fig, renderer):
    issues, detail, advice = [], [], []
    count = Counter()
    masks = None
    templates = Counter()
    leads = []
    for a in [*fig.axes, fig]:
        if not a.get_visible():
            continue
        for obj in a.texts:
            arrow = getattr(obj, "arrow_patch", None)
            if arrow is not None and arrow.get_visible() and obj.get_visible():
                leads.append(
                    (obj, arrow.get_transform().transform_path(arrow.get_path()))
                )
    for i, ax in enumerate([*fig.axes, fig]):
        if not ax.get_visible():
            continue
        ref = f"Panel {i + 1}" if ax is not fig else "Figure"
        labels = [t for t in ax.texts if t.get_visible() and t.get_text().strip()]
        # Heat-map cell text and axis-free tables are not callout density signals.
        if ax is not fig and ax.axison and not ax.images:
            count.update(t.get_text().strip() for t in labels)
            titles = [
                getattr(ax, k, None) for k in ("title", "_left_title", "_right_title")
            ]
            titles = [
                t
                for t in titles
                if t is not None and t.get_visible() and t.get_text().strip()
            ]
            headings = " ".join(t.get_text() for t in titles)
            metric = " ".join(
                [ax.get_xlabel(), ax.get_ylabel(), *(t.get_text() for t in labels)]
            )
            if re.search(r"overlap|重叠", headings, re.IGNORECASE) and re.search(
                r"(?i)(?:\bP|Pr)\s*\([^)]*(?:[<>]|greater|less)|superiority|排序概率|优势概率",
                metric,
            ):
                advice.append(
                    f"{ref}: verify metric name. Rank probability with ties is not distribution overlap. Check the 0.5 reference and use matching notation."
                )
            for t in labels + titles:
                plain = t.get_text().strip()
                if t in titles:
                    plain = re.sub(r"^.*?\s+[-–—]\s+", "", plain)
                stem = re.sub(r"[+−-]?\d+(?:[.,]\d+)?", "∗", plain)
                if stem.count("∗") >= 2 and len(stem) > 12:
                    templates[stem] += 1
            numeric = [t for t in labels if re.search(r"\d", t.get_text())]
            if (
                len(numeric) > 3
                or sum(
                    len(re.findall(r"\d+(?:[.,]\d+)?", t.get_text())) for t in numeric
                )
                >= 6
            ):
                advice.append(
                    f"{ref}: check whether repeated numeric labels can move to the caption or a table."
                )
        for t in labels:
            box = text_box(t, renderer)
            if box.width <= 1 or box.height <= 1:
                continue
            if masks is None:
                try:
                    masks = dict(_paint(fig))
                except (ValueError, OverflowError) as e:
                    issues.append("Ink check incomplete: " + str(e))
                    return issues, detail, advice
            pad = min(fig.dpi / 144, box.height * 0.09, box.width * 0.09)
            types = _hits(masks, box.padded(-pad))
            if any(
                obj is not t and path.intersects_bbox(box.padded(-pad), filled=False)
                for obj, path in leads
            ):
                types.append("other leader")
            if not types:
                continue
            name = t.get_text().strip()[:72]
            issues.append(f"{ref}: label over {'/'.join(types)} ink: {name}")
            detail.append(
                {
                    "location": ref,
                    "label": name,
                    "ink": types,
                    "rect_fraction": [
                        round(float(x), 5)
                        for x in box.transformed(fig.transFigure.inverted()).extents
                    ],
                }
            )
    for stem, qty in templates.items():
        if qty >= 3:
            advice.append(
                f"Numeric phrase ×{qty}: {stem[:60]}. State the shared metric once and move supporting values to the caption."
            )
    for term, qty in count.items():
        if qty >= 3 and len(term) > 4:
            advice.append(
                f"Repeated text ×{qty}: {term[:42]}. Consider a shared header if meaning stays clear."
            )
    return issues, detail, advice


class LabelPlacer:
    """Place short direct labels on a finished Axes. Never move data or rescale axes.

    Call after final limits, layout, legends and all data. Submit essential labels first.
    Returns an Annotation or None. Check .unplaced and keep essential names in a key.
    """

    def __init__(self, ax, clearance_pt=1.2):
        self.ax = ax
        self.fig = fig = ax.figure
        if not math.isfinite(clearance_pt) or clearance_pt < 0:
            raise ValueError("Expected nonnegative clearance.")
        fig.canvas.draw()
        self.renderer = r = fig.canvas.get_renderer()
        self.masks = dict(_paint(fig))
        self.margin = clearance_pt * fig.dpi / 72
        self.occupied = []
        self.unplaced = []
        for axis in fig.axes:
            if not axis.get_visible():
                continue
            for item in axis.texts:
                if item.get_visible() and item.get_text().strip():
                    self.occupied.append(text_box(item, r))
            leg = axis.get_legend()
            if leg is not None and leg.get_visible():
                self.occupied.append(leg.get_window_extent(r))
        for item in [*fig.texts, *fig.legends]:
            if item.get_visible():
                self.occupied.append(item.get_window_extent(r))

    def add(self, xy, text, **kw):
        if not str(text).strip():
            raise ValueError("Supply a visible label.")
        ax = self.ax
        anchor = ax.transData.transform(xy)
        if not np.isfinite(anchor).all() or not ax.bbox.contains(*anchor):
            self.unplaced.append(str(text))
            return None
        t = ax.annotate(text, xy, xytext=(0, 0), textcoords="offset points", **kw)
        t.set_in_layout(False)
        # No distant orphan labels. Try edge and diagonal offsets around the true point.
        try:
            for gap in (5, 8, 11):
                for x, y in [
                    (0, 1),
                    (1, 0),
                    (-1, 0),
                    (0, -1),
                    (1, 1),
                    (-1, 1),
                    (1, -1),
                    (-1, -1),
                ]:
                    t.set_ha({0: "center", 1: "left", -1: "right"}[x])
                    t.set_va({0: "center", 1: "bottom", -1: "top"}[y])
                    t.set_position((gap * x, gap * y))
                    t.update_positions(self.renderer)
                    b = text_box(t, self.renderer)
                    padded = b.padded(self.margin)
                    if not ax.bbox.contains(*padded.min) or not ax.bbox.contains(
                        *padded.max
                    ):
                        continue
                    if padded.count_overlaps(self.occupied) or _hits(
                        self.masks, padded
                    ):
                        continue
                    self.occupied.append(b)
                    return t
        except Exception:
            t.remove()
            raise
        t.remove()
        self.unplaced.append(str(text))
        return None
