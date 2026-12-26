"""Non-mutating checks of Matplotlib data geometry and labelled sample summaries."""

from __future__ import annotations

import re
from collections import Counter

import numpy as np
from matplotlib.collections import PathCollection
from matplotlib.colors import to_rgba
from matplotlib.lines import Line2D


def panels(fig):
    """Preserve figure axes numbering, then visit child insets in breadth-first order."""
    todo = list(fig.axes)
    seen = set()
    for ax in todo:
        if ax in seen:
            continue
        seen.add(ax)
        if ax.get_visible():
            todo.extend(ax.child_axes)
            yield ax
        else:
            yield None


def _visible(a):
    alpha = a.get_alpha()
    return a.get_visible() and (alpha is None or np.any(np.asarray(alpha) > 0))


def _points(ax):
    """Return explicit data points, not path vertices, legend proxies or axes guides."""
    for i, a in enumerate([*ax.lines, *ax.collections]):
        if not _visible(a):
            continue
        if isinstance(a, Line2D):
            if (
                a.get_transform() != ax.transData
                or not a.get_markersize()
                or a.get_marker() in (None, "None", "", " ")
            ):
                continue
            p = a.get_xydata()
            indices = np.arange(len(p))
            every = a.get_markevery()
            if every is not None:
                if isinstance(every, int) and every > 0:
                    every = slice(None, None, every)
                if (
                    isinstance(every, tuple)
                    and len(every) == 2
                    and all(isinstance(x, int) for x in every)
                    and every[1] > 0
                ):
                    every = slice(every[0], None, every[1])
                if not isinstance(every, (slice, list, np.ndarray)):
                    continue
                indices = indices[every]
                p = p[indices]
            color = to_rgba(a.get_color())[:3]
        elif isinstance(a, PathCollection) and a.get_offset_transform() == ax.transData:
            p = np.ma.asarray(a.get_offsets(), dtype=float).filled(np.nan)
            indices = np.arange(len(p))
            colors = a.get_facecolors()
            if not len(colors):
                colors = a.get_edgecolors()
            color = tuple(colors[0, :3]) if len(colors) == 1 else None
        else:
            continue
        if p.ndim != 2 or not p.size:
            continue
        ok = np.isfinite(p).all(axis=1)
        if isinstance(a, PathCollection):
            sizes = a.get_sizes()
            if len(sizes):
                ok &= np.resize(sizes, len(ok)) > 0
            alpha = a.get_alpha()
            if alpha is not None:
                ok &= np.resize(alpha, len(ok)) > 0
            visible = np.zeros(len(ok), dtype=bool)
            for rgba in (a.get_facecolors(), a.get_edgecolors()):
                if len(rgba):
                    visible |= np.resize(rgba[:, 3], len(ok)) > 0
            ok &= visible
        if ok.any():
            yield i, a, p[ok], indices[ok], color


def _coverage(ax, panel, i, artist, points, rows):
    limits = np.sort([ax.get_xlim(), ax.get_ylim()], axis=1)
    margin = 8 * np.finfo(float).eps * np.maximum(np.abs(limits), np.finfo(float).tiny)
    outside = (points < limits[:, 0] - margin[:, 0]) | (
        points > limits[:, 1] + margin[:, 1]
    )
    off = outside.any(axis=1)
    examples = [
        {
            "index": int(rows[k]),
            "xy": points[k].tolist(),
            "axes": "".join(axis for axis, b in zip("xy", outside[k]) if b),
        }
        for k in np.flatnonzero(off)[:8]
    ]
    return {
        "panel": panel,
        "artist": i,
        "label": str(artist.get_label()),
        "total": len(off),
        "inside": int((~off).sum()),
        "outside": int(off.sum()),
        "examples": examples,
        "limits": limits.tolist(),
        "clip_on": bool(artist.get_clip_on()),
    }


def _plain(a):
    return a.get_linestyle() in ("", "None", " ", None) or a.get_linewidth() == 0


def _named(a):
    s = str(a.get_label() or "")
    return s if not s.startswith("_") else ""


def _misalignment(ax, panel, layers, points_per_pixel):
    """Look for separated marker/stroke layers sharing a nonconstant value sequence.

    Deliberately conservative. A trend fit need not pass through measurements.
    Work in display coordinates, so log scales and axis direction are respected.
    """
    strokes = {}
    for j, l in enumerate(ax.lines):
        if (
            not _visible(l)
            or _plain(l)
            or l.get_drawstyle() != "default"
            or l.get_transform() != ax.transData
            or l.get_marker() not in (None, "None", "", " ")
        ):
            continue
        xy = l.get_xydata()
        if len(xy) < 2 or not np.isfinite(xy).all():
            continue
        strokes.setdefault((len(xy), to_rgba(l.get_color())[:3]), []).append((j, l, xy))
    for i, a, p, _, color in layers:
        if (
            len(p) < 2
            or color is None
            or isinstance(a, Line2D)
            and (not _plain(a) or a.get_markevery() is not None)
        ):
            continue
        candidates = strokes.get((len(p), color), [])
        if not candidates:
            continue
        # Match the value sequence, not just the category positions which many lines share.
        matches = [
            (j, line, data)
            for j, line, data in candidates
            if not (_named(a) and _named(line) and _named(a) != _named(line))
            and np.array_equal(data[:, 1], p[:, 1])
        ]
        if len(matches) != 1:
            continue
        j, _, data = matches[0]
        if np.array_equal(data, p) or np.ptp(p[:, 1]) == 0:
            continue
        dots = ax.transData.transform(p)
        line = ax.transData.transform(data)
        if not (np.isfinite(dots).all() and np.isfinite(line).all()):
            continue
        if line[-1, 0] < line[0, 0]:
            line = line[::-1]
        if not np.all(np.diff(line[:, 0]) > 0):
            continue
        span = np.ptp(dots[:, 0])
        if (
            span <= 0
            or np.max(np.abs(dots[:, 0] - ax.transData.transform(data)[:, 0]))
            > span * 0.25
        ):
            continue
        y = np.interp(dots[:, 0], line[:, 0], line[:, 1])
        x = np.clip(dots[:, 0], line[0, 0], line[-1, 0])
        gap = np.hypot(dots[:, 0] - x, dots[:, 1] - y) * points_per_pixel
        k = np.flatnonzero(gap > 0.05)
        if not len(k):
            continue
        estimated = ax.transData.inverted().transform(np.c_[x, y])
        if not np.isfinite(estimated).all():
            continue
        yield {
            "panel": panel,
            "line": j,
            "markers": i,
            "count": len(k),
            "examples": [
                {
                    "index": int(v),
                    "marker": p[v].tolist(),
                    "line_at_marker_or_endpoint": estimated[v].round(10).tolist(),
                    "gap_pt": round(float(gap[v]), 4),
                }
                for v in k[:5]
            ],
        }


_LABEL = re.compile(
    r"(?i)(?<![a-z])(?P<key>mean|median|平均值?|均值|中位数)(?![a-z])\s*[:=：]?\s*(?P<value>[+\-−]?\d+(?:\.\d+)?)(?![\d.,]\d|[\deE%])"
)


def _rounding(ax, panel, layers):
    """Suggest rechecking double rounding only where dots, guide and annotation agree on scope."""
    texts = [
        m for t in ax.texts if t.get_visible() for m in _LABEL.finditer(t.get_text())
    ]
    if not texts:
        return
    clouds = [
        p
        for _, a, p, _, _ in layers
        if not isinstance(a, Line2D) or _plain(a) and a.get_markevery() is None
    ]
    if not clouds:
        return
    raw = max(clouds, key=len)
    if len(raw) < 3:
        return
    # A highlighted subset must not change the population. Never pool unknown groups.
    if len(clouds) > 1:
        full = Counter(map(tuple, raw))
        if any(Counter(map(tuple, c)) - full for c in clouds if c is not raw):
            return
    for dim, trans in [(1, ax.get_yaxis_transform()), (0, ax.get_xaxis_transform())]:
        guides = [
            float(l.get_xydata()[0, dim])
            for l in ax.lines
            if _visible(l)
            and not _plain(l)
            and l.get_transform() == trans
            and len(l.get_xydata()) == 2
            and np.ptp(l.get_xydata()[:, dim]) == 0
        ]
        if not guides:
            continue
        for m in texts:
            key = m.group("key").lower()
            v = m.group("value").replace("−", "-")
            precision = len(v.partition(".")[2])
            func = np.median if key in ("median", "中位数") else np.mean
            value = float(func(raw[:, dim]))
            if not np.isfinite(value):
                continue
            direct = round(value, precision)
            if float(v) == direct:
                continue
            intermediate = round(value, precision + 1)
            if round(intermediate, precision) == float(v) and any(
                np.isclose(intermediate, g, rtol=1e-12, atol=1e-12) for g in guides
            ):
                yield {
                    "panel": panel,
                    "axis": "xy"[dim],
                    "statistic": key,
                    "n": len(raw),
                    "raw": value,
                    "guide": intermediate,
                    "printed": float(v),
                    "round_once": direct,
                }


def data_review(fig, ratio):
    coverage, shifts, rounding = [], [], []
    problems = []
    for panel, ax in enumerate(panels(fig), 1):
        if ax is None or ax.name != "rectilinear":
            continue
        layers = list(_points(ax))
        for i, artist, p, rows, _ in layers:
            info = _coverage(ax, panel, i, artist, p, rows)
            coverage.append(info)
            if info["outside"] and info["clip_on"]:
                problems.append(
                    f"Panel {panel}: {info['outside']}/{info['total']} point centers outside axes in {info['label']} (artist {i}), e.g. {info['examples'][0]['xy']}. Expand limits or state the zoom and visible count."
                )
        shifts.extend(_misalignment(ax, panel, layers, 72 * ratio / fig.dpi))
        rounding.extend(_rounding(ax, panel, layers))
    for r in shifts:
        e = r["examples"][0]
        problems.append(
            f"Panel {r['panel']}: possible line/marker mismatch at {r['count']} points. Line {r['line']} at {e['line_at_marker_or_endpoint']} vs marker {e['marker']} on layer {r['markers']}. Share the same coordinates for connected marks."
        )
    for r in rounding:
        problems.append(
            f"Panel {r['panel']}: possible double rounding of {r['statistic']} from {r['n']} points. Printed {r['printed']:g}, raw {r['raw']:.10g}, round once to {r['round_once']:g}. Verify the sample and units."
        )
    return problems, {
        "point_coverage": coverage,
        "line_marker_mismatches": shifts,
        "rounding_review": rounding,
    }
