"""Rendered-series evidence for the author. An unobserved distinction is not a pass."""

from __future__ import annotations

import hashlib
from itertools import combinations

import numpy as np
from matplotlib.collections import PathCollection
from matplotlib.colors import to_hex, to_rgba
from matplotlib.container import BarContainer
from matplotlib.markers import MarkerStyle


def _light(rgb):
    a = np.array(rgb[:3])
    a = np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
    y = float(a @ [0.2126, 0.7152, 0.0722])
    return 116 * y ** (1 / 3) - 16 if y > 0.008856 else 903.3 * y


def _shape(path):
    # Compare actual scatter paths, including custom markers.
    data = np.asarray(path.vertices).round(5)
    return hashlib.sha256((data + 0.0).astype("<f8").tobytes()).hexdigest()[:16]


def _symbol(marker):
    s = MarkerStyle(marker)
    return _shape(s.get_path().transformed(s.get_transform()))


SYMBOLS = {_symbol(m): m for m in "os^DvPX*<>+xdh"}


def _points(digest, *coords):
    for v in coords:
        values = np.ma.asarray(v, dtype="<f8").filled(np.nan)
        digest.update(str(values.shape).encode())
        digest.update(np.ascontiguousarray(values).tobytes())


def tag_series(handle, key):
    """Give a manual artist an audit ID, leaving the legend, SVG IDs and geometry alone."""
    if not isinstance(key, str) or not key.strip() or key.startswith("_"):
        raise ValueError("Expected a public series ID")
    if not hasattr(handle, "get_label"):
        raise TypeError("Pass a Line2D, PathCollection or BarContainer, not a list")
    handle._paper_series_key = key
    return handle


def _name(artist):
    return getattr(artist, "_paper_series_key", None) or artist.get_label()


def _panel(ax, number):
    digest = hashlib.sha256()
    seen, missing, varying, unsupported = {}, 0, 0, 0
    bg = np.asarray(ax.get_facecolor())[:3]

    def add(who, kind, rgba, **visual):
        nonlocal missing
        if not rgba[3]:
            return
        if not who or str(who).startswith("_"):
            missing += 1
            return
        who = str(who)
        rgb = rgba[3] * np.asarray(rgba[:3]) + (1 - rgba[3]) * bg
        key = who, kind, to_hex(rgba, keep_alpha=True), tuple(visual.items())
        seen[key] = dict(
            id=who,
            kind=kind,
            color=to_hex(rgba),
            alpha=round(float(rgba[3]), 3),
            lstar=round(_light(rgb), 2),
            **visual,
        )

    for line in ax.lines:
        if (
            not line.get_visible()
            or line.get_alpha() == 0
            or line.get_transform() != ax.transData
        ):
            continue
        ls = str(line.get_linestyle())
        marker = str(line.get_marker())
        props = {}
        if marker not in ("None", "none", "", " ") and line.get_markersize() > 0:
            props["marker"] = marker
            props["fill"] = to_rgba(line.get_markerfacecolor())[3] > 0
        if ls not in ("None", "none", "", " ") and line.get_linewidth() > 0:
            props["linestyle"] = ls
        if not props or not len(line.get_xdata()):
            continue
        _points(digest, line.get_xydata())
        ink = line.get_color()
        if "linestyle" not in props:
            ink = (
                line.get_markerfacecolor()
                if props.get("fill")
                else line.get_markeredgecolor()
            )
        add(_name(line), "line", to_rgba(ink, line.get_alpha()), **props)

    for group in ax.containers:
        if not isinstance(group, BarContainer):
            continue
        bars = [p for p in group.patches if p.get_visible() and p.get_alpha() != 0]
        if not bars:
            continue
        _points(digest, [p.get_bbox().bounds for p in bars])
        samples = {(p.get_facecolor(), p.get_hatch()) for p in bars}
        if len(samples) != 1:
            varying += 1
            continue
        rgba, hatch = samples.pop()
        add(_name(group), "bar", rgba, hatch=hatch or "")

    for dots in ax.collections:
        if not dots.get_visible() or dots.get_alpha() == 0:
            continue
        if (
            not isinstance(dots, PathCollection)
            or dots.get_offset_transform() != ax.transData
        ):
            unsupported += 1
            continue
        _points(digest, dots.get_offsets())
        fill = dots.get_facecolors()
        solid = bool(len(fill) and np.any(fill[:, 3] > 0))
        colors = fill if solid else dots.get_edgecolors()
        if (
            len(dots.get_paths()) != 1
            or not len(colors)
            or not np.all(colors == colors[0])
        ):
            varying += 1
            continue
        key = _shape(dots.get_paths()[0])
        add(_name(dots), "scatter", colors[0], marker=SYMBOLS.get(key, key), fill=solid)

    marks = list(seen.values())
    pairs, alerts = 0, []
    for a, b in combinations(marks[:64], 2):
        if a["id"] == b["id"]:
            continue
        pairs += 1
        if any(
            a.get(k) != b.get(k)
            for k in ("kind", "linestyle", "marker", "fill", "hatch")
        ):
            continue
        delta = abs(a["lstar"] - b["lstar"])
        if delta < 10:
            alerts.append({"ids": [a["id"], b["id"]], "delta_lstar": round(delta, 2)})
    state = (
        (
            "partial"
            if missing or varying or unsupported or len(marks) > 64
            else "compared"
        )
        if pairs
        else "no_named_pair"
    )
    return {
        "panel": number,
        "mark_count": len(marks),
        "marks": marks[:64],
        "unnamed": missing,
        "mixed": varying,
        "coverage": state,
        "unsupported_collections": unsupported,
        "pairs_checked": pairs,
        "pairs_limited": len(marks) > 64,
        "similar": alerts[:12],
        "sampled_coordinates_sha256": digest.hexdigest(),
    }


def review_series(fig):
    out = []
    for n, ax in enumerate(fig.axes, 1):
        if not ax.get_visible() or ax.name != "rectilinear":
            continue
        try:
            out.append(_panel(ax, n))
        except (
            ValueError,
            TypeError,
            IndexError,
            AttributeError,
            OverflowError,
        ) as exc:
            out.append(
                {
                    "panel": n,
                    "marks": [],
                    "pairs_checked": 0,
                    "similar": [],
                    "coverage": "unavailable",
                    "unavailable": type(exc).__name__,
                }
            )
    return out
