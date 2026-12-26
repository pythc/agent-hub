"""Original, deterministic layout exercises using synthetic data. No paper assets.
Run with a case ID from find_reference.py or a layout name. Each draw_* function
has an editable data block. Replace it and the labels before using the layout.
"""

import argparse
import json
from pathlib import Path

import matplotlib as mpl
import numpy as np
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from matplotlib.patches import Rectangle

INK, SEA, CLAY, BLUE = "#233847", "#087568", "#B34F2E", "#4961A3"
MUTE, RULE = "#566A78", "#CCD7DB"
CONFIG = {
    "font.family": "DejaVu Sans",
    "font.size": 8,
    "axes.labelsize": 8.4,
    "axes.titlesize": 8,
    "axes.edgecolor": MUTE,
    "axes.linewidth": 0.58,
    "axes.labelcolor": INK,
    "text.color": INK,
    "axes.spines.top": False,
    "axes.spines.right": False,
    "axes.titlepad": 5,
    "xtick.color": INK,
    "ytick.color": INK,
    "xtick.major.size": 2.4,
    "ytick.major.size": 2.4,
    "lines.linewidth": 1.45,
    "legend.frameon": False,
    "legend.fontsize": 7.7,
    "svg.fonttype": "none",
    "svg.hashsalt": "layout-study",
    "pdf.fonttype": 42,
}


def draw_se(fig, rng):
    """End each series at its own final observation."""
    x = np.arange(0, 25, 2)
    ax = fig.subplots()
    for j, (label, c, mark) in enumerate(
        [("A", SEA, "o"), ("B", CLAY, "s"), ("C", BLUE, "^")]
    ):
        t = x[: len(x) - j]
        y = 0.53 * np.exp(-t / 5) + 0.16 + j * 0.16 + 0.02 * np.sin(t + j)
        ax.plot(t, y, color=c, marker=mark, ms=3.3)
        ax.text(t[-1] + 0.9, y[-1], label, color=c, va="center", weight="bold")
    ax.set(
        xlabel="Training time (h)",
        ylabel="Loss",
        xlim=(0, 28),
        xticks=np.arange(0, 25, 6),
        ylim=(0.09, 1.08),
    )


def draw_grid(fig, rng):
    """Keep ranges identical so that a change of shape remains visible."""
    t = np.arange(24)
    axes = fig.subplots(1, 2, sharex=True, sharey=True, gridspec_kw={"wspace": 0.12})
    fig.subplots_adjust(top=0.693)
    for i, ax in enumerate(axes):
        y = (
            8
            + 22 * np.exp(-(((t - 8 - 3 * i) / (2 + 2 * i)) ** 2))
            + 27 * np.exp(-(((t - 17) / 2.8) ** 2))
        )
        ax.plot(t, y, color=SEA)
        ax.plot(t, 6 + 0.66 * y[::-1], color=CLAY, ls="--")
        ax.set(
            title=["Weekday", "Weekend"][i],
            xticks=[0, 8, 16, 23],
            xlim=(0, 23),
            ylim=(0, 42),
        )
    axes[0].set_ylabel("Trips per hour")
    axes[0].legend(
        ["Members", "Guests"], ncol=2, loc="upper center", bbox_to_anchor=(1.05, 1.47)
    )
    fig.text(0.54, 0.046, "Hour of day", ha="center")


def field(offset=0.0):
    y, x = np.mgrid[-2:2:70j, -3:3:110j]
    return np.cos(1.8 * y - offset) * np.sin(x + 0.9 * y) + 0.25 * np.sin(
        3 * x - offset
    )


def draw_map(fig, rng):
    """Use identical coordinates and one colour key for both spatial grids."""
    axes = fig.subplots(1, 2, gridspec_kw={"wspace": 0.045})
    fig.subplots_adjust(left=0.05, right=0.95, bottom=0.32, top=0.76)
    for ax, key, shift in zip(axes, ["Initial", "Later"], [0, 1.2]):
        im = ax.imshow(field(shift), vmin=-1.25, vmax=1.25, cmap="BrBG", origin="lower")
        ax.set_axis_off()
        ax.set_title(key)
    cb = fig.colorbar(
        im,
        cax=fig.add_axes([0.26, 0.246, 0.48, 0.036]),
        orientation="horizontal",
        ticks=[-1, 0, 1],
    )
    cb.set_label("Anomaly (a.u.)", labelpad=2)


def draw_mp(fig, rng):
    """A horizontal slice of the field lines up with its summary on the right."""
    z = field()
    a, b = fig.subplots(
        1, 2, sharey=True, gridspec_kw={"width_ratios": [2.7, 1], "wspace": 0.12}
    )
    a.imshow(
        z,
        aspect="auto",
        origin="lower",
        cmap="viridis",
        extent=(0, z.shape[1], 0, z.shape[0]),
    )
    fig.subplots_adjust(top=0.768)
    a.set(xlabel="Column", ylabel="Row")
    b.plot(z.mean(axis=1), np.arange(z.shape[0]) + 0.5, color=SEA)
    b.axvline(0, lw=0.6, color=MUTE, ls="--")
    b.set_xticks([-0.03, 0, 0.03], ["−3", "0", "3"])
    b.set_xlabel("Mean (×10⁻²)")
    inset = fig.add_axes([0.18, 0.887, 0.24, 0.035])
    cb = fig.colorbar(
        a.images[0], cax=inset, orientation="horizontal", ticks=[-1, 0, 1]
    )
    cb.ax.tick_params(colors=INK, labelsize=7.5, pad=1)
    cb.outline.set_edgecolor(MUTE)


def draw_band(fig, rng):
    """Separate the central estimate from the spread of replicate curves."""
    t = np.linspace(0, 10, 120)
    slope = rng.normal(0.22, 0.04, (70, 1))
    draws = 1 - np.exp(-t * slope) + rng.normal(0, 0.04, (70, 1))
    lo, mid, hi = np.quantile(draws, [0.1, 0.5, 0.9], axis=0)
    ax = fig.subplots()
    ax.fill_between(
        t, lo, hi, color=SEA, alpha=0.19, lw=0, label="10th–90th percentiles"
    )
    ax.plot(t, mid, color=SEA, label="Median")
    ax.legend(loc="lower right")
    ax.set(xlabel="Elapsed time (s)", ylabel="Response (a.u.)", xlim=(0, 10))


def draw_density(fig, rng):
    """Report counts per hexagon and leave empty cells white."""
    x = rng.normal(0, 1, 6200)
    y = 0.53 * x + rng.normal(0, 0.76, len(x))
    ax = fig.subplots()
    pts = ax.hexbin(x, y, gridsize=30, mincnt=1, cmap="viridis", linewidths=0.14)
    fig.colorbar(pts, ax=ax, aspect=17, pad=0.04, label="Count")
    ax.set(xlabel="Score 1", ylabel="Score 2")


def draw_heat(fig, rng):
    """Anchor the diverging scale at zero. Mark the unmeasured cell explicitly."""
    z = np.array(
        [[-4, -3, -1, 0, 1], [-2, 1, 2, 3, 4], [0, 1, 3, 5, 4], [np.nan, 0, 2, 4, 3]],
        float,
    )
    ax = fig.subplots()
    im = ax.imshow(z, cmap="BrBG", vmin=-5, vmax=5, aspect="auto")
    ax.set_xticks(np.arange(5), [1, 2, 4, 8, 16])
    ax.set_yticks(np.arange(4), ["A", "B", "C", "D"])
    for (i, j), v in np.ndenumerate(z):
        ax.text(
            j,
            i,
            "N/A" if np.isnan(v) else f"{v:g}",
            ha="center",
            va="center",
            color="white" if abs(v) >= 3 else INK,
        )
    ax.set(xlabel="Batch size", ylabel="Method")
    fig.colorbar(im, ax=ax, label="Change (pp)", ticks=[-5, 0, 5], pad=0.05)


def draw_box(fig, rng):
    """Separate raw observations and Tukey boxes on the category axis."""
    groups = [rng.normal(m, s, 32) for m, s in [(3, 0.55), (3.65, 1.02), (4.1, 0.39)]]
    ax = fig.subplots()
    for j, ys in enumerate(groups):
        ax.scatter(
            j + rng.uniform(-0.26, -0.045, len(ys)), ys, color=SEA, s=9, lw=0, alpha=0.7
        )
        ax.boxplot(
            ys,
            positions=[j + 0.13],
            widths=0.18,
            showfliers=False,
            manage_ticks=False,
            medianprops={"color": CLAY, "linewidth": 1.8},
            boxprops={"color": INK},
        )
    ax.set(xlim=(-0.52, 2.52), ylabel="Mass (g)")
    ax.set_xticks([0, 1, 2], ["Group A", "Group B", "Group C"])


def draw_bar(fig, rng):
    """Order signed differences and keep the common zero visible."""
    delta = np.array([-5, -2.8, -1.5, 0.8, 2.3, 3.6, 6])
    ax = fig.subplots()
    ax.barh(np.arange(7), delta, height=0.64, color=np.where(delta < 0, CLAY, SEA))
    ax.set_yticks(np.arange(7), list("ABCDEFG"))
    ax.set(
        xlim=(-6.5, 6.5),
        xticks=[-6, -3, 0, 3, 6],
        xlabel="Difference from baseline (pp)",
        ylabel="Task",
    )
    ax.axvline(0, color=INK, lw=0.65)
    ax.spines["left"].set_visible(False)
    ax.tick_params(axis="y", length=0)


def draw_scatter(fig, rng):
    """Equal physical scales let the diagonal express exact agreement."""
    x = rng.uniform(1, 9, 44)
    y = 0.68 * x + 1.7 + rng.normal(0, 0.67, x.shape)
    ax = fig.subplots()
    ax.plot([0, 10], [0, 10], ls="--", c=MUTE, lw=0.8, label="Equality")
    ax.scatter(x, y, s=16, color=SEA, edgecolor="white", lw=0.42, label="Sample")
    ax.set(
        xlim=(0, 10),
        ylim=(0, 10),
        aspect="equal",
        xlabel="Before (s)",
        ylabel="After (s)",
    )
    ax.legend(loc="center left", bbox_to_anchor=(1, 0.5), borderaxespad=0.2)
    fig.subplots_adjust(left=0.06, right=0.76)


def draw_flow(fig, rng):
    """Distinguish the two branches by label and position."""
    nodes = [
        (0.1, 0.5, "Signal"),
        (0.41, 0.5, "Encoder"),
        (0.83, 0.77, "Level"),
        (0.83, 0.23, "Trend"),
    ]
    ax = fig.subplots()
    fig.subplots_adjust(left=0.04, right=0.96, bottom=0.13)
    ax.axis("off")
    for j, (x, y, label) in enumerate(nodes):
        ax.add_patch(
            Rectangle(
                (x - 0.096, y - 0.114),
                0.192,
                0.228,
                facecolor="#D4EDE7" if j == 1 else "#F3F6F8",
                ec=SEA if j == 1 else MUTE,
                lw=0.76,
            )
        )
        ax.text(
            x, y, label, va="center", ha="center", weight="bold" if j == 1 else "normal"
        )
    for i, j in [(0, 1), (1, 2), (1, 3)]:
        x, y, _ = nodes[i]
        u, v, _ = nodes[j]
        ax.annotate(
            "",
            (u - 0.096, v),
            (x + 0.096, y),
            arrowprops={"arrowstyle": "->", "lw": 1, "color": INK},
        )
    ax.text(0.41, 0.24, "Shared weights", color=SEA, ha="center")


def draw_hist(fig, rng):
    """Pool observations to determine the common bin edges."""
    a, b = rng.normal(10, 2, 190), rng.normal(14, 3, 190)
    edges = np.histogram_bin_edges(np.r_[a, b], bins=20)
    ax = fig.subplots()
    for x, c, ls in [(a, SEA, "-"), (b, CLAY, "--")]:
        ax.stairs(*np.histogram(x, bins=edges), color=c, ls=ls, lw=1.35)
    ax.set(xlabel="Duration (ms)", ylabel="Count", ylim=(0, None))
    ax.legend(["A", "B"], loc="upper right")


def draw_cdf(fig, rng):
    """Show every jump of an empirical CDF without spline interpolation."""
    ax = fig.subplots()
    for m, c, ls in [(1, SEA, "-"), (1.72, CLAY, "--")]:
        x = np.sort(rng.lognormal(m, 0.58, 150))
        ax.step(
            np.r_[0, x], np.arange(len(x) + 1) / len(x), where="post", color=c, ls=ls
        )
    ax.set(
        xlim=(0, None),
        ylim=(0, 1.055),
        xlabel="Latency (ms)",
        ylabel="Cumulative fraction",
    )
    ax.legend(["Local", "Remote"], loc="center right")


def draw_stack(fig, rng):
    """Keep the component of interest on one baseline. Units remain additive."""
    data = np.array([[4, 5, 7, 13, 25], [8, 9, 9, 10, 10], [5, 4, 6, 5, 5]])
    ax = fig.subplots()
    for i, (d, c, label) in enumerate(
        zip(data, [SEA, "#7CA4AB", "#C7D7D6"], ["Queue", "Compute", "Transfer"])
    ):
        ax.bar(
            np.arange(len(d)),
            d,
            bottom=data[:i].sum(0),
            width=0.62,
            label=label,
            color=c,
            edgecolor="white",
            lw=0.4,
        )
    ax.set_xticks(np.arange(5), [10, 20, 30, 40, 50])
    ax.set(xlabel="Requests per second", ylabel="Duration (ms)")
    ax.legend(loc="upper left")


def draw_timeline(fig, rng):
    """The exact same horizontal coordinate represents the same instant."""
    ax = fig.subplots()
    for k, c in enumerate([SEA, BLUE, CLAY]):
        for j, (start, duration) in enumerate([(0, 2), (2, 1), (3, 2.3)]):
            ax.barh(
                j, duration, left=start + k * 2.35, height=0.62, color=c, alpha=0.93
            )
            ax.text(
                start + k * 2.35 + duration / 2,
                j,
                str(k + 1),
                ha="center",
                va="center",
                color="white",
            )
    ax.set_yticks([0, 1, 2], ["Load", "Run", "Write"])
    ax.set(xlim=(0, 10.5), ylim=(2.6, -0.6), xlabel="Elapsed time (ms)")
    ax.spines["left"].set_visible(False)
    ax.tick_params(axis="y", length=0)


def draw_range(fig, rng):
    """Use the same reference value for every group. Intervals need not be symmetric."""
    mid = np.array([-0.18, 0.05, 0.17, 0.25, 0.46])
    lo = np.array([-0.34, -0.03, -0.09, 0.16, 0.28])
    hi = np.array([0.03, 0.21, 0.29, 0.41, 0.58])
    ax = fig.subplots()
    y = np.arange(5)
    ax.axvline(0, color=MUTE, ls="--", lw=0.8)
    ax.errorbar(
        mid, y, xerr=np.vstack([mid - lo, hi - mid]), fmt="o", ms=5, lw=1.12, color=SEA
    )
    ax.set_yticks(y, list("EDCBA"))
    ax.set(
        xlabel="Difference (s), illustrative interval",
        ylabel="Site",
        ylim=(-0.55, 4.55),
    )
    ax.spines["left"].set_visible(False)
    ax.tick_params(axis="y", length=0)


def draw_rank(fig, rng):
    """Track identities through ranks. Position is ordinal."""
    ranks = [[1, 2, 4], [2, 4, 3], [3, 1, 1], [4, 3, 2]]
    ax = fig.subplots()
    for i, vals in enumerate(ranks):
        col = [SEA, MUTE, CLAY, BLUE][i]
        ax.plot(vals, color=col, marker="o", ms=4)
        for x, y in [(-0.14, vals[0]), (2.14, vals[-1])]:
            ax.text(x, y, "ABCD"[i], ha="center", va="center", color=col, weight="bold")
    ax.set_xticks([0, 1, 2], ["Round 1", "Round 2", "Round 3"])
    ax.set(ylim=(4.4, 0.6), yticks=[1, 2, 3, 4], ylabel="Rank", xlim=(-0.3, 2.3))
    ax.spines[:].set_visible(False)
    ax.tick_params(length=0)


def draw_alluvial(fig, rng):
    """Allocate both margins from the same nonnegative flow matrix."""
    flow = np.array([[31, 12], [8, 29], [7, 13]])
    fig.subplots_adjust(left=0.03, right=0.97, bottom=0.13)
    ax = fig.subplots()
    ax.axis("off")
    a, b = flow.sum(1), flow.sum(0)
    margin = lambda v: np.r_[0, v[:-1]].cumsum() + np.linspace(0, 12, len(v))
    left, right = margin(a), margin(b)
    x = np.linspace(0, 1, 100)
    w = x * x * (3 - 2 * x)
    colors = [SEA, BLUE, CLAY]
    for i, row in enumerate(flow):
        for j, m in enumerate(row):
            y = (1 - w) * (left[i] + row[:j].sum()) + w * (right[j] + flow[:i, j].sum())
            ax.fill_between(x, y, y + m, color=colors[i], alpha=0.5, lw=0)
    for t, labels, pos, size, side in [(0, "ABC", left, a, -1), (1, "XY", right, b, 1)]:
        for i, h in enumerate(size):
            ax.add_patch(
                Rectangle(
                    (t - 0.013, pos[i]), 0.026, h, fc=colors[i] if t == 0 else INK
                )
            )
            ax.text(
                t + side * 0.049,
                pos[i] + h / 2,
                f"{labels[i]}  {h}",
                ha="left" if t else "right",
                va="center",
            )
    ax.set(xlim=(-0.23, 1.23), ylim=(flow.sum() + 13, -1))


def draw_frontier(fig, rng):
    """Mark non-dominated observations, minimizing cost and maximizing score."""
    cost = rng.uniform(0.3, 8, 39)
    score = 64 + 11 * np.log1p(cost) + rng.normal(0, 1.7, len(cost))
    efficient = np.array(
        [
            not np.any((cost <= c) & (score >= s) & ((cost < c) | (score > s)))
            for c, s in zip(cost, score)
        ]
    )
    ax = fig.subplots()
    ax.scatter(cost[~efficient], score[~efficient], color="#A5B4BE", s=14, lw=0)
    ax.scatter(
        cost[efficient],
        score[efficient],
        color=SEA,
        marker="D",
        s=21,
        lw=0,
        label="Non-dominated",
    )
    ax.set(xlabel="Cost (GFLOPs)", ylabel="Accuracy (%)")
    ax.legend(loc="lower right")


def draw_table(fig, rng):
    """Align the exact values with a row of dots so the reader can verify ranks."""
    value = np.array([76.4, 77.8, 79.3, 82.5, 84.7])
    ax = fig.subplots()
    fig.subplots_adjust(left=0.23, right=0.80, top=0.76)
    y = np.arange(5)
    ax.scatter(value, y, s=24, c=SEA, zorder=3)
    ax.grid(axis="x", lw=0.58, color=RULE)
    ax.set_yticks(y, [f"Model {k}" for k in "EDCBA"])
    ax.set(xlabel="Accuracy (%)", xlim=(75, 86), ylim=(-0.55, 4.55))
    for i, v in enumerate(value):
        ax.text(
            1.19,
            i,
            f"{v:.1f}",
            transform=ax.get_yaxis_transform(),
            ha="right",
            va="center",
            family="DejaVu Sans Mono",
        )
    ax.text(1.19, 1.05, "Exact (%)", transform=ax.transAxes, ha="right", weight="bold")
    ax.spines["left"].set_visible(False)
    ax.tick_params(axis="y", length=0, pad=8)


def draw_image(fig, rng):
    """Extract identical windows from two aligned analytical patterns."""
    y, x = np.mgrid[-2:2:120j, -2:2:120j]
    z = np.sin(8 * (x * x + 0.5 * y * y)) * np.exp(-0.26 * (x * x + y * y))
    coarse = np.repeat(np.repeat(z[::4, ::4], 4, axis=0), 4, axis=1)
    axes = fig.subplots(1, 3, gridspec_kw={"wspace": 0.13})
    fig.subplots_adjust(left=0.04, right=0.96, bottom=0.08, top=0.79)
    for ax, arr, key in zip(
        axes,
        [z, coarse[36:82, 64:110], z[36:82, 64:110]],
        ["Full field", "Coarse crop", "Reference crop"],
    ):
        ax.imshow(arr, cmap="gray", vmin=-1, vmax=1, interpolation="nearest")
        ax.set_axis_off()
        ax.set_title(key)
    axes[0].add_patch(
        Rectangle((63.5, 35.5), 46, 46, fill=False, lw=1, edgecolor="#FFBD49")
    )


def draw_bubble(fig, rng):
    """Scale marker area with count. Keep the size key separate."""
    x = np.arange(1, 14)
    y = np.sqrt(x) * 8 + 56 + rng.normal(0, 1, len(x))
    m = np.array([4, 8, 8, 16, 5, 8, 10, 12, 8, 6, 4, 6, 16])
    ax = fig.subplots()
    fig.subplots_adjust(right=0.72)
    ax.scatter(x, y, s=m * 10, color=SEA, lw=0, alpha=0.78)
    for k in [4, 8, 16]:
        ax.scatter([], [], s=k * 10, color=SEA, lw=0, alpha=0.78, label=str(k))
    ax.legend(
        title="Size (M)",
        loc="center left",
        bbox_to_anchor=(1.04, 0.5),
        labelspacing=1.3,
    )
    ax.set(
        xlim=(0, 14),
        xticks=[0, 3, 6, 9, 12],
        ylim=(60, 89),
        xlabel="Time (ms)",
        ylabel="Accuracy (%)",
    )


def draw_paired(fig, rng):
    """Plot only valid pairs. Keep the original readings and signed differences."""
    a = np.array([2.2, 2.8, 3.3, 3.6, 4.4, 4.9, 5.4, 5.9])
    b = np.array([2.9, 4.2, 2.3, 4.6, 4.9, 6.2, 5.1, 6.6])
    left, right = fig.subplots(1, 2, gridspec_kw={"wspace": 0.68})
    fig.subplots_adjust(right=0.92)
    for i, (start, end) in enumerate(zip(a, b)):
        c = SEA if start <= end else CLAY
        left.plot([0, 1], [start, end], color=c, marker="o", lw=0.95, ms=3.5)
        right.plot((i % 5) * 0.09, end - start, marker="o", color=c, ms=4)
    left.set_xticks([0, 1], ["Before", "After"])
    left.set(xlim=(-0.23, 1.23), ylabel="Time (s)")
    right.axhline(0, lw=0.7, color=MUTE, ls="--")
    right.set(ylabel="Change (s)", xlim=(-0.21, 0.57), ylim=(-1.45, 1.7))
    right.set_xticks([0.18], ["After − before"])


def draw_delta(fig, rng):
    """Subtract within each run before computing quantiles across runs."""
    x = np.arange(0, 25, 2)
    a = 4 + 0.5 * x + rng.normal(0, 0.7, (80, len(x)))
    b = a + 0.8 * np.sin(x / 5) + rng.normal(0, 0.36, a.shape)
    lo, mid, hi = np.quantile(b - a, [0.1, 0.5, 0.9], axis=0)
    top, bot = fig.subplots(
        2, 1, sharex=True, gridspec_kw={"height_ratios": [1.7, 1], "hspace": 0.21}
    )
    top.plot(x, np.median(a, axis=0), c=SEA, label="A")
    top.plot(x, np.median(b, axis=0), c=CLAY, ls="--", label="B")
    top.set(ylabel="Score", yticks=[5, 10, 15])
    top.legend(loc="upper left", ncol=2, borderaxespad=0)
    bot.axhline(0, lw=0.7, color=MUTE, ls="--")
    bot.fill_between(x, lo, hi, color=CLAY, alpha=0.22, lw=0)
    bot.plot(x, mid, color=CLAY, lw=1.1)
    bot.set(
        xlabel="Time (h)",
        ylabel="B − A",
        xlim=(0, 24),
        xticks=[0, 6, 12, 18, 24],
        yticks=[-1, 0, 1],
    )


def draw_slo(fig, rng):
    """Identify the largest sampled load satisfying both limits. No extrapolation."""
    load = np.arange(10, 81, 10)
    wait = np.array([43, 51, 63, 80, 122, 161, 207, 268])
    step = np.array([17, 20, 22, 24, 26, 29, 37, 46])
    caps = [100, 30]
    ok = (wait <= caps[0]) & (step <= caps[1])
    axes = fig.subplots(2, 1, sharex=True, gridspec_kw={"hspace": 0.26})
    for ax, t, cap, label in zip(axes, [wait, step], caps, ["First (ms)", "Step (ms)"]):
        ax.axhline(cap, ls="--", color=CLAY, lw=0.95)
        if ok.any():
            ax.axvline(load[ok].max(), lw=0.9, ls=":", color=MUTE)
        ax.plot(load, t, "o-", ms=3.4, color=SEA, lw=1.15)
        ax.set(ylabel=label, yticks=[cap, 2 * cap] if cap == 100 else [20, 30, 40])
    axes[0].text(
        0.02, 0.83, "Limit", color=CLAY, transform=axes[0].transAxes, va="top", size=7.5
    )
    axes[-1].set(xticks=load, xlabel="Load (requests/s)")


def draw_iso(fig, rng):
    """Use exact shared observations at one budget and one score."""
    cost = np.array([1, 2, 3, 4, 5, 6, 7])
    base = np.array([58, 64, 68, 71, 74, 76, 77])
    alt = np.array([63, 69, 74, 76, 78, 79, 80])
    ax = fig.subplots()
    ax.plot(cost, base, "o-", color=BLUE, label="A", ms=3.3)
    ax.plot(cost, alt, "s-", color=SEA, label="B", ms=3.3)
    arrow = {
        "arrowstyle": "<->",
        "mutation_scale": 7,
        "lw": 1,
        "color": INK,
        "shrinkA": 2,
        "shrinkB": 2,
    }
    # B at index 2 and A at index 4 have the same score.
    assert alt[2] == base[4]
    ax.annotate("", (cost[2], alt[2]), (cost[4], base[4]), arrowprops=arrow)
    ax.annotate("", (cost[2], alt[2]), (cost[2], base[2]), arrowprops=arrow)
    ax.text(3.16, 66.5, f"+{alt[2] - base[2]} pp", color=INK)
    ax.text(1.15, 76.3, f"Save {cost[4] - cost[2]} h", color=INK)
    ax.legend(loc="lower right", ncol=2)
    ax.set(
        xlabel="Training cost (GPU h)",
        ylabel="Accuracy (%)",
        xticks=cost,
        ylim=(56, 82),
    )


def render(key, path):
    path = Path(path)
    kind = path.suffix.lower().lstrip(".")
    if kind not in {"pdf", "svg", "png"}:
        raise ValueError("Use .svg, .png or .pdf")
    draw = globals().get("draw_" + key)
    if not callable(draw):
        raise KeyError(f"Unknown layout {key}")
    with mpl.rc_context(CONFIG):
        fig = Figure(figsize=(4.12, 2.38), dpi=180)
        FigureCanvasAgg(fig)
        fig.subplots_adjust(left=0.16, right=0.94, bottom=0.224, top=0.837)
        draw(fig, np.random.default_rng(712))
        fig.text(
            0.97,
            0.955,
            "SYNTHETIC DATA   /   LAYOUT STUDY",
            color=MUTE,
            fontsize=6.2,
            ha="right",
            va="top",
        )
        with path.open("xb") as stream:
            fig.savefig(
                stream,
                format=kind,
                dpi=220,
                facecolor="white",
                metadata={"Date": None} if kind == "svg" else None,
            )
    return fig


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("id", help="Case ID or layout name")
    parser.add_argument(
        "--out", required=True, type=Path, help="New SVG, PDF or PNG file"
    )
    args = parser.parse_args()
    doc = json.loads(
        (Path(__file__).resolve().parents[1] / "references/library.json").read_text(
            encoding="utf-8"
        )
    )
    key = next((r["recipe"] for r in doc["examples"] if r["id"] == args.id), args.id)
    if key not in doc["recipes"]:
        parser.error("Unknown case or layout. See find_reference.py --list.")
    try:
        render(key, args.out)
    except (OSError, ValueError, KeyError) as exc:
        parser.error(str(exc))
    print(args.id, doc["recipes"][key]["title"], "· 模拟数据构图示例", args.out)
