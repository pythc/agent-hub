"""Alternative layouts for ordered measurements. Coordinates always come from the source table."""

from decimal import Decimal

import matplotlib.pyplot as plt
import numpy as np
from figure_tools import INK, MARKERS, STYLES
from matplotlib.text import Text
from matplotlib.ticker import MaxNLocator
from matplotlib.transforms import Bbox
from paper_palette import series_colors
from visual_choices import PALETTES

# Filled and open marks remain distinct when color is unavailable.
PAPER_COLORS = ("#214C78", "#B95527", "#247467", "#87577B", "#927422", "#45646E")
PAPER_AX = "#53606D"
GRID = "#DDE2E6"


def layout_palette(a):
    name = getattr(a, "style", "clean")
    fallback = PAPER_COLORS if name in ("clean", "serif") else PALETTES[name]
    return series_colors(getattr(a, "palette", None), fallback)


def paper_axis(ax):
    ax.tick_params(axis="y", length=0, pad=4, labelsize=7.4)
    ax.tick_params(
        axis="x", length=2.6, width=0.55, pad=3.2, labelsize=7.4, color=PAPER_AX
    )
    ax.spines[["top", "left", "right"]].set_visible(False)
    ax.spines["bottom"].set(color=PAPER_AX, linewidth=0.58)
    ax.grid(True, axis="y", color=GRID, linewidth=0.43)
    ax.set_axisbelow(True)
    ax.yaxis.labelpad = 5.2
    ax.xaxis.labelpad = 4.0


def series_labels(fig, ax, lines, notes):
    """Use the right margin only if all last observations finish together and fit."""
    ends = []
    for ln in lines:
        points = ln.get_xydata()
        ends.append(points[np.isfinite(points[:, 1])][-1])
    labels = []
    fallback = "different endpoints or long names"
    if len({float(p[0]) for p in ends}) == 1 and all(
        len(ln.get_label()) <= 22 for ln in lines
    ):
        for ln, pt in zip(lines, ends):
            labels.append(
                ax.annotate(
                    ln.get_label(),
                    xy=pt,
                    xytext=(5.5, 0),
                    textcoords="offset points",
                    ha="left",
                    va="center",
                    color=ln.get_color(),
                    fontsize=8.2,
                    parse_math=False,
                    bbox={"facecolor": "white", "ec": "none", "pad": 0.75},
                )
            )
        fig.canvas.draw()
        renderer = fig.canvas.get_renderer()
        boxes = [label.get_window_extent(renderer) for label in labels]
        # Keep an unambiguous visual attachment. Never move a point to fit a label.
        wide = max(b.width for b in boxes) > 0.21 * fig.bbox.width
        close = any(
            a.padded(2).overlaps(b.padded(2))
            for i, a in enumerate(boxes)
            for b in boxes[i + 1 :]
        )
        if (
            not wide
            and not close
            and all(
                fig.bbox.contains(*b.max) and fig.bbox.contains(*b.min) for b in boxes
            )
        ):
            return
        fallback = "crowded or long end labels"
        for label in labels:
            label.remove()
    notes.append("Using a shared legend: " + fallback)
    legend = ax.legend(
        handles=lines,
        labels=[line.get_label() for line in lines],
        loc="lower center",
        bbox_to_anchor=(0.5, 1.01),
        borderaxespad=0,
        ncol=1
        if max(len(line.get_label()) for line in lines) > 17
        else min(3, len(lines)),
        handlelength=1.8,
        columnspacing=1.0,
        handletextpad=0.5,
    )
    for text in legend.get_texts():
        text.set_parse_math(False)


def differences(rows, names):
    """Difference of reported values only. No inferred pairing, imputation, or fitting."""
    values = {g: {} for g in names}
    for r in rows:
        values[r["series"]][float(r["x"])] = r["y"]
    a, b = (values[name] for name in names)
    if set(a) != set(b):
        raise ValueError(
            "Aligned view needs identical x sets. Use explicit missing y for a known gap, or use direct."
        )
    pairs = []
    for x in sorted(a):
        if a[x] is None or b[x] is None:
            continue
        d = Decimal(b[x]) - Decimal(a[x])
        if not np.isfinite(float(d)):
            raise ValueError("Non-finite difference.")
        pairs.append((x, d))
    if not pairs:
        raise ValueError("No jointly observed x values for differences.")
    return pairs


def gap_strip(ax, pairs, names, unit, notes):
    """Zero-referenced points show observed differences, never an interpolated crossover."""
    x = np.array([p[0] for p in pairs])
    vals = np.array([float(p[1]) for p in pairs])
    amplitude = max(abs(vals))
    if amplitude == 0:
        raise ValueError(
            "All differences are zero. Use the primary plot and report equality."
        )
    ax.spines[["top", "left", "right"]].set_visible(False)
    ax.spines["bottom"].set(color=PAPER_AX, linewidth=0.58)
    ax.axhline(0, color=PAPER_AX, lw=0.58, zorder=0)
    ax.vlines(x, 0, vals, color="#6A7986", lw=1.05, zorder=1)
    points = ax.scatter(x, vals, color=INK, s=9, zorder=2, linewidths=0)
    points.set_gid("signed-observations")
    ax.set_ylabel(
        names[1] + " − " + names[0] + " (" + unit + ")",
        fontsize=7.5,
        labelpad=5,
        parse_math=False,
    )
    ax.tick_params(axis="both", labelsize=7.4, color=PAPER_AX)
    ax.tick_params(axis="y", length=0, pad=4)
    lo, hi = min(0, min(vals)), max(0, max(vals))
    # Allow a full label and white space between the outermost observation and x ticks.
    if len(x) <= 9:
        ax.set_ylim(lo - amplitude * 1.05, hi + amplitude * 1.05)
        ax.set_yticks([0])
        for xi, di in pairs:
            s = format(di, "+f").replace("-", "−") if di else "0"
            above = di >= 0
            ax.annotate(
                s,
                (xi, float(di)),
                xytext=(0, 4.2 if above else -4.2),
                textcoords="offset points",
                ha="center",
                va="bottom" if above else "top",
                fontsize=7.1,
            )
    else:
        ax.set_ylim(lo - amplitude * 0.12, hi + amplitude * 0.12)
        ax.yaxis.set_major_locator(MaxNLocator(3))
    ax.xaxis.labelpad = 4
    notes.append(
        f"Observed differences: {names[1]} minus {names[0]}. {len(pairs)} shared, nonmissing x positions. No interval estimated."
    )


def focus_annotation(ax, lines, rows, x):
    """Attach raw values to a chosen measured x. Do not interpolate or change coordinates."""
    by_name = {r["series"]: r["y"] for r in rows if r["x"] == x}
    keys = [ln.get_label() for ln in lines]
    if len(keys) != 2 or any(by_name.get(k) is None for k in keys):
        raise ValueError("--focus-x needs two actual observations at the requested x.")
    vals = [by_name[k] for k in keys]
    ax.figure.canvas.draw()
    fig = ax.figure
    renderer = fig.canvas.get_renderer()
    pts = ax.transData.transform([(x, float(v)) for v in vals])
    # Try the space between horizontal guides, without covering measured points or a line.
    guides = sorted(
        [ax.bbox.y0, ax.bbox.y1]
        + [
            ax.get_yaxis_transform().transform((0, y))[1]
            for y in ax.get_yticks()
            if min(ax.get_ylim()) < y < max(ax.get_ylim())
        ]
    )
    label = "   ·   ".join(k + " " + str(v) for k, v in zip(keys, vals))
    ann = ax.annotate(
        label,
        xy=(x, float(vals[0])),
        xytext=(0, 0),
        ha="center",
        va="center",
        fontsize=7.5,
        textcoords="offset points",
        parse_math=False,
        color=INK,
        arrowprops={
            "arrowstyle": "-",
            "color": PAPER_AX,
            "linewidth": 0.55,
            "shrinkA": 2,
            "shrinkB": 4.4,
        },
        zorder=12,
    )
    ann.update_positions(renderer)
    estimate = Text.get_window_extent(ann, renderer)
    other = [Text.get_window_extent(t, renderer) for t in ax.texts if t is not ann]
    paths = [ln.get_transform().transform_path(ln.get_path()) for ln in lines]
    options = []
    px = pts[0, 0]
    scale = fig.dpi / 72
    for guide_index, b0 in enumerate(guides[1:]):
        a0 = guides[guide_index]
        py = (a0 + b0) / 2
        upper = py > pts[:, 1].max()
        if not upper and py >= pts[:, 1].min():
            continue
        idx = pts[:, 1].argmax() if upper else pts[:, 1].argmin()
        dy = py - pts[idx, 1]
        if abs(dy) < 15 * scale or b0 - a0 < estimate.height + scale * 1.5:
            continue
        for dx in (-21, 21, 0, -34, 34):
            box = Bbox.from_bounds(
                px + dx * scale - estimate.width / 2,
                py - estimate.height / 2,
                estimate.width,
                estimate.height,
            ).padded(3 * scale)
            if not (ax.bbox.contains(*box.min) and ax.bbox.contains(*box.max)):
                continue
            if any(path.intersects_bbox(box, filled=False) for path in paths) or any(
                box.overlaps(b) for b in other
            ):
                continue
            # A short diagonal is distinguishable from a vertical guide.
            score = abs(abs(dy) / scale - 25) + abs(abs(dx) - 19) * 0.55
            if upper != (pts[:, 1].mean() < (ax.bbox.y0 + ax.bbox.y1) * 0.5):
                score += 15
            options.append((score, dx, dy / scale, idx))
    if not options:
        ann.remove()
        raise ValueError(
            "No clear space for this label. Try more height or put the two values in the caption."
        )
    _, dx, dy, idx = min(options, key=lambda v: v[0])
    ann.xy = (x, float(vals[idx]))
    ann.set_position((dx, dy))
    return ann


def trend(a, groups, series, clean, notes, apply_ticks):
    """Build a direct-label or aligned trend, using all measured x and y."""
    if len(groups) > len(PAPER_COLORS):
        raise ValueError(
            "Use facets with a stable method key for more than six series."
        )
    aligned = a.layout == "aligned"
    if aligned and len(groups) != 2:
        raise ValueError("Aligned differences require exactly two series.")
    if a.zero and a.yscale != "linear":
        raise ValueError("Zero is incompatible with a log y axis.")
    diffs = differences(clean, groups) if aligned else None
    fig = plt.figure(
        figsize=(a.width_mm / 25.4, a.height_mm / 25.4), layout="constrained"
    )
    fig.get_layout_engine().set(w_pad=4.5 / 72, h_pad=4.5 / 72, hspace=0.035)
    if aligned:
        top, bottom = fig.subplots(2, 1, sharex=True, height_ratios=(1.90, 1))
        gap_strip(bottom, diffs, groups, a.delta_unit, notes)
    else:
        top = bottom = fig.subplots()
    lines = []
    for idx, (name, xs, ys) in enumerate(series):
        color = layout_palette(a)[idx]
        dense = len(xs) > 28
        size = (3.00 if idx % 2 else 4.85) * (0.58 if dense else 1)
        (ln,) = top.plot(
            xs,
            ys,
            label=name,
            marker=MARKERS[idx],
            color=color,
            markerfacecolor=color if idx % 2 else "white",
            markeredgecolor=color,
            markeredgewidth=0.40 if idx % 2 else 0.92,
            markersize=size,
            linestyle=STYLES[idx] if dense or len(groups) > 2 else "-",
            linewidth=1.18,
            solid_capstyle="round",
            solid_joinstyle="round",
            zorder=3 + idx,
            clip_on=False,
        )
        ln.set_gid("observations-" + str(idx + 1))
        lines.append(ln)
    top.set(xscale=a.xscale, yscale=a.yscale, ylabel=a.ylabel)
    bottom.set_xlabel(a.xlabel)
    top.margins(x=0.048 if not aligned else 0.075, y=0.105)
    if a.zero:
        ymin, ymax = top.get_ylim()
        if all(np.nanmin(ys) >= 0 for _, _, ys in series):
            top.set_ylim(0, ymax)
        elif all(np.nanmax(ys) <= 0 for _, _, ys in series):
            top.set_ylim(ymin, 0)
        else:
            top.set_ylim(min(0, ymin), max(0, ymax))
    if a.yscale == "linear":
        top.yaxis.set_major_locator(MaxNLocator(5, steps=[1, 2, 2.5, 5, 10]))
    if a.xscale == "linear":
        bottom.xaxis.set_major_locator(MaxNLocator(5))
    apply_ticks(bottom)
    paper_axis(top)
    if aligned:
        top.spines["bottom"].set_visible(False)
        top.tick_params(axis="x", bottom=False, labelbottom=False)
        fig.align_ylabels([top, bottom])
    series_labels(fig, top, lines, notes)
    if a.focus_x is not None:
        focus_annotation(top, lines, clean, a.focus_x)
        notes.append(
            f"Label shows the two supplied values at x={a.focus_x}. Check the leader and surrounding space."
        )

    return fig, notes


def interval_panels(a, panels, labels, estimates):
    """Show a common measure by condition with invariant row order and scale."""
    count = len(panels)
    separate = a.layout == "facets"
    if not 2 <= count <= (6 if separate else 3):
        raise ValueError(
            "Use 2–6 panels in facets, or overlay 2–3 conditions in grouped."
        )
    fig, axs = plt.subplots(
        1,
        count if separate else 1,
        sharey=True,
        sharex=True,
        squeeze=False,
        figsize=(a.width_mm / 25.4, a.height_mm / 25.4),
        layout="constrained",
    )
    fig.get_layout_engine().set(w_pad=4 / 72, h_pad=4 / 72, wspace=0.045)
    handles = []
    for i, name in enumerate(panels):
        ax = axs[0, i] if separate else axs[0, 0]
        y = np.arange(len(labels), dtype=float)
        if not separate:
            y += (i - (count - 1) / 2) * (0.68 / count)
        lo, mid, hi = np.array([estimates[(name, k)] for k in labels]).T
        c = layout_palette(a)[i]
        # The only displacement is categorical row spacing. All intervals keep their numeric positions.
        line = ax.hlines(y, lo, hi, colors=c, linewidths=1.25)
        line.set_gid(f"bounds-{i + 1}")
        (pt,) = ax.plot(
            mid,
            y,
            linestyle="none",
            marker=MARKERS[i],
            ms=4.6 if separate else 4,
            mfc=c,
            mec="white",
            mew=0.43,
            label=name,
            color=c,
        )
        pt.set_gid(f"estimates-{i + 1}")
        handles.append(pt)
        if separate:
            ax.set_title(
                name,
                loc="center",
                fontsize=8.1,
                weight="regular",
                color=c,
                pad=6,
                parse_math=False,
            )
    first = axs[0, 0]
    first.set_yticks(np.arange(len(labels)), labels, parse_math=False)
    first.set_ylim(len(labels) - 0.44, -0.56)
    for ax in axs.flat:
        ax.spines[["left", "top", "right"]].set_visible(False)
        ax.tick_params(axis="y", length=0, pad=4)
        ax.grid(axis="x", linewidth=0.4, color=GRID)
        if a.reference is not None:
            ax.axvline(
                a.reference, lw=0.7, color=PAPER_AX, linestyle=(0, (3, 2)), zorder=1.6
            )
        if a.xscale == "linear":
            ax.xaxis.set_major_locator(
                MaxNLocator(
                    5 if not separate or a.width_mm / count >= 40 else 3,
                    steps=[1, 2, 2.5, 5, 10],
                )
            )
        else:
            ax.set_xscale("log")
        ax.margins(x=0.09)
    if not separate:
        legend = first.legend(
            handles=handles,
            labels=panels,
            ncol=count,
            loc="lower center",
            bbox_to_anchor=(0.5, 1.0),
            borderaxespad=0,
            handlelength=1,
            handletextpad=0.28,
        )
        for text in legend.get_texts():
            text.set_parse_math(False)
    fig.supxlabel(a.xlabel, fontsize=8.1, weight="regular")
    return fig, [
        "State the interval definition in the caption: " + a.interval,
        "Shared horizontal scale and row order. Each panel-label pair has its own supplied interval.",
    ]
