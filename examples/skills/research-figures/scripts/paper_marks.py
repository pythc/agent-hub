"""Optional, composable Matplotlib marks for comparisons. No global style state."""

import numpy as np
from matplotlib.colors import to_rgba
from matplotlib.text import Text
from matplotlib.transforms import offset_copy


def _vector(v, name, length=None):
    a = np.ma.asarray(v, dtype=float).filled(np.nan)
    if a.ndim != 1 or not a.size or not np.isfinite(a).all():
        raise ValueError(f"{name} must be a nonempty finite vector")
    if length is not None and len(a) != length:
        raise ValueError(f"{name} must have one entry per row")
    return a


def row_marks(ax, y, values, *, bounds=None, baseline=None, color="#275B65",
              fill=None, marker="o", size=4.5, height=.42, linewidth=1.05):
    """Draw points, optional absolute (lower, upper) vectors and optional baseline bars.

    Supply an explicit, meaningful baseline for bars. Call once per group to vary
    shapes/colors. Set axis limits, ticks, reference line and units in the caller.
    """
    y = _vector(y, "y")
    values = _vector(values, "values", len(y))
    if len(np.unique(y)) != len(y):
        raise ValueError("Give each row a distinct position within one series")
    if ax.get_yscale() == "log" and np.any(y <= 0):
        raise ValueError("Log axis requires positive row positions")
    err = None
    left = values
    if bounds is not None:
        lo, hi = bounds
        left = _vector(lo, "lower", len(y))
        right = _vector(hi, "upper", len(y))
        if np.any(left > values) or np.any(values > right):
            raise ValueError("Expected lower <= value <= upper")
        err = np.stack([values - left, right - values])
    if ax.get_xscale() == "log" and np.any(left <= 0):
        raise ValueError("Log axis requires positive values and limits")
    if marker is None and err is None and baseline is None:
        raise ValueError("Supply a marker, bounds or a baseline")
    bars = None
    ink = to_rgba(color)
    if baseline is not None:
        baseline = float(baseline)
        if not np.isfinite(baseline) or ax.get_xscale() != "linear":
            raise ValueError("Baseline bars need a finite origin on a linear axis")
        if not np.isfinite(height) or height <= 0:
            raise ValueError("Bar height must be positive")
        face = to_rgba(fill) if fill is not None else (*ink[:3], .18 * ink[3])
        bars = ax.barh(y, values - baseline, left=baseline, height=height,
                       facecolor=face, edgecolor=ink, linewidth=.5, zorder=2)
    marks = ax.errorbar(values, y, xerr=err, fmt="none" if marker is None else "",
                        marker=marker, linestyle="none", color=ink, markersize=size,
                        elinewidth=linewidth, capsize=2, capthick=.85, zorder=3)
    return marks, bars


def value_columns(ax, y, columns, *, side="right", pad=7, gap=9, fontsize=8,
                  color="#252932", header_pad=5, bold=(), header_weight="normal"):
    """Add measured text columns aligned to data rows. Widths and offsets use points.

    columns maps headings to already formatted strings. Order matches y, even on
    inverted axes. Columns are laid out from the axis outwards. Reserve room via
    constrained layout or explicit margins. Increase pad for ticks on the same side.
    """
    y = _vector(y, "y")
    if len(np.unique(y)) != len(y):
        raise ValueError("Duplicate row position")
    if side not in ("left", "right") or not columns:
        raise ValueError("Supply columns and side='left' or 'right'")
    if not np.isfinite([pad, gap, fontsize, header_pad]).all() or min(pad, gap, header_pad) < 0 or fontsize <= 0:
        raise ValueError("Use nonnegative offsets and a positive font size")
    if ax.get_yscale() == "log" and np.any(y <= 0):
        raise ValueError("Log axis requires positive row positions")
    fig = ax.figure
    specs = []
    for name, values in columns.items():
        if isinstance(values, str):
            raise ValueError("Pass a sequence of cells, not a string")
        cells = list(map(str, values))
        if len(cells) != len(y):
            raise ValueError(f"Column {name!r} must have one cell per row")
        specs.append((str(name), cells, "bold" if name in bold else "normal"))
    # Measure without registering phantom text on the figure. Leave data limits alone.
    def width(text, weight):
        label = Text(text=text, fontsize=fontsize, weight=weight, parse_math=False)
        label.set_figure(fig)
        return label.get_window_extent().width * 72 / fig.dpi

    edge = 1 if side == "right" else 0
    cursor = float(pad)
    placed = {}
    for name, cells, weight in specs:
        span = max(width(name, header_weight), *(width(v, weight) for v in cells))
        dx = cursor + span if edge else -cursor
        text = dict(ha="right", color=color, fontsize=fontsize, clip_on=False,
                    parse_math=False, zorder=5)
        row_transform = offset_copy(ax.get_yaxis_transform(), fig, x=dx, units="points")
        head_transform = offset_copy(ax.transAxes, fig, x=dx, y=header_pad, units="points")
        heading = ax.text(edge, 1, name, transform=head_transform, va="bottom",
                          weight=header_weight, **text)
        values = [ax.text(edge, pos, v, transform=row_transform, va="center",
                          weight=weight, **text) for pos, v in zip(y, cells)]
        placed[name] = (heading, values)
        cursor += span + gap
    return placed


def sweep_focus(ax, x, selected, *, color="#e7f0f7", fraction=.32, **kwargs):
    """Highlight selected sampled settings, with padding in axis space.

    Pass a Boolean mask, e.g., reported == reported.max(). No CI is inferred.
    Adjacent selected settings share a span. Never bridge unselected settings.
    Call after setting the x scale and limits.
    """
    x = _vector(x, "x")
    mask = np.asarray(selected)
    if mask.dtype.kind != "b" or mask.shape != x.shape or np.ma.is_masked(selected):
        raise ValueError("Supply one Boolean decision per measured setting")
    if len(x) < 2 or not np.all(np.diff(x) > 0) or not 0 < fraction < .5:
        raise ValueError("Need increasing settings and a padding fraction between 0 and .5")
    if ax.get_xscale() not in ("linear", "log") or (ax.get_xscale()=="log" and min(x)<=0):
        raise ValueError("Use a linear scale or positive settings on a log scale")
    transform = ax.xaxis.get_transform()
    u = transform.transform(x)
    gaps = np.diff(u)
    bounds = np.flatnonzero(np.diff(np.r_[False, mask, False]))
    spans = []
    limits, auto = ax.get_xlim(), ax.get_autoscalex_on()
    for i, end in bounds.reshape(-1, 2):
        j = end-1
        left = u[i] - fraction * gaps[max(0, i-1)]
        right = u[j] + fraction * gaps[min(j, len(gaps)-1)]
        a, b = transform.inverted().transform([left,right])
        if not np.isfinite([a,b]).all():
            raise ValueError("Extreme span, specify manually")
        spans.append((a,b))
    style = {"facecolor": color, "edgecolor": "none", "zorder": 0, **kwargs}
    try:
        return [ax.axvspan(a, b, **style) for a,b in spans]
    finally:
        ax.set_xlim(limits, auto=auto)
