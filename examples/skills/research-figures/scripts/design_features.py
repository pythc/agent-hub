"""Conservative observations for preference matching. Unknown and mixed cases abstain."""

from __future__ import annotations
import colorsys
import re
from collections import Counter
from matplotlib.collections import PathCollection
from matplotlib.colors import to_rgba
from matplotlib.text import Text


def layout(panels):
    if len(panels) == 1:
        return "one"
    if len(panels) not in (2, 3):
        return None
    x, y, w, h = zip(*(p["frame_pt"] for p in panels))

    # Do not confuse insets or twins with aligned panels.
    def separate(left, size):
        spans = sorted((a, a + b) for a, b in zip(left, size))
        return all(e <= t + 0.2 for (_, e), (t, _) in zip(spans, spans[1:]))

    def aligned(left, size):
        return max(left) - min(left) < 0.08 * min(size) and min(size) > 0.8 * max(size)

    if separate(x, w) and aligned(y, h):
        return "row" if len(x) == 2 else "triptych"
    if len(x) == 2 and separate(y, h) and aligned(x, w):
        return "stack"


def _font(t):
    name = t.get_fontproperties().get_name().lower()
    if re.search(
        r"sans|helvetica|arial|calibri|aptos|roboto|verdana|inter\b|苹方|雅黑|黑体",
        name,
    ):
        return "sans"
    if re.search(
        r"serif|times|georgia|garamond|palatino|baskerville|stixgeneral|cambria|宋体",
        name,
    ):
        return "serif"


def _tone(rgba):
    r, g, b, a = rgba
    hue, sat, v = colorsys.rgb_to_hsv(r, g, b)
    if a < 0.4 or sat < 0.35 or v < 0.26:
        return None
    if hue * 360 < 56 or hue * 360 > 334:
        return "warm"
    if 125 < hue * 360 < 255:
        return "cool"
    return "other"


def _single(values):
    values = set(values)
    return next(iter(values)) if len(values) == 1 else None


def describe(fig, panels, lines):
    axes = [fig.axes[p["panel"] - 1] for p in panels]
    guides = []
    markers = []
    tones = set()
    if not axes or len(axes) != len([ax for ax in fig.axes if ax.get_visible()]):
        return {}
    fonts = Counter(
        _font(t)
        for t in fig.findobj(Text)
        if t.get_visible() and str(t.get_text()).strip()
    )
    for ax in axes:
        if any(im.get_visible() for im in ax.images):
            return {}
        grid = [
            l
            for l in ax.get_xgridlines() + ax.get_ygridlines()
            if l.get_visible()
            and l.get_linewidth() > 0
            and to_rgba(l.get_color(), l.get_alpha())[3] > 0.1
        ]
        contrasts = []
        for line in grid:
            rgba = to_rgba(line.get_color(), line.get_alpha())
            contrasts.append(
                max(abs(a - b) for a, b in zip(rgba[:3], ax.get_facecolor()[:3]))
                * rgba[3]
                * line.get_linewidth()
            )
        # A dark grid is not the light grid in the comparisons.
        guides.append(
            None
            if contrasts and not 0.015 <= max(contrasts) <= 0.28
            else ("on" if grid else "off")
        )
        for l in lines(ax):
            if len(l.get_xdata()) < 3:
                continue
            tones.add(_tone(to_rgba(l.get_color(), l.get_alpha())))
            if l.get_markevery() is not None:
                markers.append(None)
            else:
                markers.append(
                    "on"
                    if l.get_marker() not in (None, "None", "", " ")
                    and l.get_markersize() > 0
                    else "off"
                )
        for c in ax.collections:
            if (
                isinstance(c, PathCollection)
                and c.get_visible()
                and len(c.get_offsets()) > 1
            ):
                if len(c.get_facecolors()) > 64:
                    tones.add("other")
                    continue
                tones.update(_tone(t) for t in c.get_facecolors())
    tone = _single(tones - {None})
    values = {
        "layout": layout(panels),
        "grid": _single(guides),
        "markers": _single(markers),
        "tone": tone if tone in ("warm", "cool") else None,
    }
    if fonts and sum(fonts.values()) >= 3:
        f, n = fonts.most_common(1)[0]
        if n >= 0.85 * sum(fonts.values()):
            values["font"] = f
    return {k: v for k, v in values.items() if v}
