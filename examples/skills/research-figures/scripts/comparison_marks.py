"""Optional reading aids. No rcParams, chart selection, file I/O or style scores."""

from __future__ import annotations

import math

import numpy as np
from matplotlib.colors import to_rgba
from matplotlib.text import Text


def track_rows(ax, y, values, **style):
    """Trace one ordered sequence using *given* positions. NaN/masks break the path."""
    y = np.asarray(np.ma.asarray(y, dtype=float).filled(np.nan))
    x = np.asarray(np.ma.asarray(values, dtype=float).filled(np.nan))
    if y.ndim != 1 or y.shape != x.shape or len(y) < 2 or not np.isfinite(y).all():
        raise ValueError(
            "Expected equal vectors with at least two finite row positions"
        )
    if not ((np.diff(y) > 0).all() or (np.diff(y) < 0).all()):
        raise ValueError("Give rows in strictly increasing or decreasing display order")
    if np.isinf(x).any() or not np.isfinite(x).any():
        raise ValueError(
            "Use NaN for missing values and include at least one observation"
        )
    if (ax.get_xscale() == "log" and (x <= 0).any()) or (
        ax.get_yscale() == "log" and (y <= 0).any()
    ):
        raise ValueError("Log axes require positive observations")
    return ax.plot(x, y, **{"marker": "o", "linewidth": 1, **style})[0]


def row_check(fig, anchors, *, width_mm=None, tolerance_mm=0.5):
    """Measure the vertical spread of each supplied set of row mates at print size.

    Each named row contains Text artists and/or (axes, x, y) data points.
    Reports geometry only. The author defines which observations correspond.
    """
    mm = float(width_mm) if width_mm is not None else fig.get_figwidth() * 25.4
    if (
        not math.isfinite(mm)
        or mm <= 0
        or not math.isfinite(tolerance_mm)
        or tolerance_mm < 0
    ):
        raise ValueError("Invalid target size or tolerance")
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    report = []
    for key, members in anchors.items():
        aligned, outside = [], []
        for index, member in enumerate(members):
            if isinstance(member, Text):
                if (
                    member.figure is not fig
                    or not member.get_visible()
                    or not member.get_text().strip()
                ):
                    raise ValueError("Expected nonempty visible text from this figure")
                box = member.get_window_extent(renderer)
                if (
                    not np.isfinite(box.extents).all()
                    or box.width <= 0
                    or box.height <= 0
                ):
                    raise ValueError("Text has no measurable area")
                y = (box.y0 + box.y1) / 2
                if not fig.bbox.contains(*box.p0) or not fig.bbox.contains(*box.p1):
                    outside.append(index)
            else:
                ax, x0, y0 = member
                if ax.figure is not fig or not ax.get_visible():
                    raise ValueError("Expected a visible axes in this figure")
                x, y = ax.transData.transform((x0, y0))
                if not np.isfinite([x, y]).all():
                    raise ValueError("Nonfinite anchor")
                if not ax.bbox.contains(x, y) or not fig.bbox.contains(x, y):
                    outside.append(index)
            aligned.append(float((fig.bbox.ymax - y) * mm / fig.bbox.width))
        if len(aligned) < 2:
            raise ValueError("Need at least two anchors per row")
        spread = max(aligned) - min(aligned)
        report.append(
            {
                "row": str(key),
                "top_mm": [round(p, 3) for p in aligned],
                "spread_mm": round(spread, 3),
                "outside": outside,
                "inspect": bool(outside or spread > tolerance_mm),
            }
        )
    return report


def label_changes(
    ax,
    bars,
    labels,
    *,
    padding=3,
    fontsize=9,
    outside="black",
    inside="white",
    **text_style,
):
    """Fit direct labels to horizontal bars on linear axes, after finalizing layout.

    Return (text artists, rows to inspect). No clipping, relimiting or data changes.
    The caller controls colors and contrast. Recompute after changing the layout.
    """
    if (
        ax.get_xscale() != "linear"
        or getattr(bars, "orientation", None) != "horizontal"
    ):
        raise ValueError("Expected horizontal barh container on a linear value axis")
    labels = list(labels)
    if len(bars) != len(labels) or any(b.axes is not ax for b in bars):
        raise ValueError("Supply one label per bar on this axes")
    if not math.isfinite(padding) or padding < 0:
        raise ValueError("Use a nonnegative finite padding in points")
    to_rgba(outside)
    to_rgba(inside)
    fig = ax.figure
    fig.canvas.draw()
    renderer = fig.canvas.get_renderer()
    pad = renderer.points_to_pixels(padding)
    items, inspect = [], []
    for i, (bar, text) in enumerate(zip(bars, labels)):
        y = bar.get_y() + bar.get_height() / 2
        x = bar.get_x() + bar.get_width()
        start, end = ax.transData.transform([(bar.get_x(), y), (x, y)])
        if not np.isfinite([start, end]).all() or not bar.get_visible():
            raise ValueError("Pass visible finite bars")
        sign = 1 if end[0] >= start[0] else -1
        sample = Text(text=str(text), fontsize=fontsize, **text_style)
        sample.set_figure(fig)
        box = sample.get_window_extent(renderer)
        span = abs(end[0] - start[0])
        shape = bar.get_window_extent(renderer)
        inset = (
            box.width + 2 * pad <= span
            and box.height + 2 * pad <= shape.height
            and ax.bbox.contains(*shape.p0)
            and ax.bbox.contains(*shape.p1)
        )
        shift = -sign if inset else sign
        free = ax.bbox.x1 - end[0] if sign > 0 else end[0] - ax.bbox.x0
        if (
            (not inset and free < box.width + pad)
            or not ax.bbox.contains(*end)
            or not ax.bbox.contains(*start)
        ):
            inspect.append(i)
        items.append((str(text), (x, y), shift, inside if inset else outside))
    artists = [
        ax.annotate(
            text,
            xy,
            xytext=(shift * padding, 0),
            textcoords="offset points",
            ha="left" if shift > 0 else "right",
            va="center",
            fontsize=fontsize,
            color=color,
            annotation_clip=False,
            **text_style,
        )
        for text, xy, shift, color in items
    ]
    return artists, inspect
