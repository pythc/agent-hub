"""Render tidy, already-analysed CSV. See references/plotting.md for semantics."""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import math
import re
from decimal import Decimal, InvalidOperation
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import numpy as np
from figure_tools import AXIS, GRID, MARKERS, STYLES, LabelPlacer, publish, style
from matplotlib import pyplot as plt
from matplotlib.colors import Normalize, TwoSlopeNorm
from matplotlib.ticker import MaxNLocator, NullLocator, PercentFormatter
from paper_palette import SCHEMES, continuous, series_colors
from visual_choices import PALETTES, PREFER

SCHEMA = {
    "line": "series x y",
    "bars": "series category value",
    "interval": "label estimate low high",
    "paired": "id before after",
    "delta": "label before after",
    "counts": "row column k n",
    "heatmap": "row column value",
    "scatter": "label x y",
    "ecdf": "series value",
}
MISSING = {"", "na", "nan", "n/a", "null", "—"}


def number(s, missing=False):
    if s.lower() in MISSING and missing:
        return math.nan
    value = float(s)
    if not math.isfinite(value):
        raise ValueError("Non-finite measurement: " + s)
    return value


def read_data(binary, kind, by_panel=False):
    r = csv.DictReader(io.StringIO(binary.decode("utf-8-sig"), newline=""))
    fields = SCHEMA[kind].split()
    if by_panel:
        fields.append("panel")
    if (
        not r.fieldnames
        or len(set(r.fieldnames)) != len(r.fieldnames)
        or not set(fields) <= set(r.fieldnames)
    ):
        raise ValueError("Expected unique headers including " + ", ".join(fields))
    data = []
    for row in r:
        if None in row or None in row.values():
            raise ValueError(f"Malformed record ending at line {r.line_num}")
        item = {k: row[k].strip() for k in fields}
        for key in ("series", "label", "row", "column", "category", "id", "panel"):
            if key in item and not item[key]:
                raise ValueError(f"Missing {key} at line {r.line_num}")
        data.append(item)
    if not data:
        raise ValueError("No data rows")
    return data


def ordered(rows, k):
    return list(dict.fromkeys(row[k] for row in rows))


def unique(keys):
    keys = list(keys)
    if len(keys) != len(set(keys)):
        raise ValueError(
            "Duplicate key. Resolve replicates explicitly before plotting."
        )


def grid(ax, axis="y"):
    ax.grid(True, axis=axis)
    ax.tick_params(axis=axis, length=0)
    ax.spines["left" if axis == "y" else "bottom"].set_visible(False)


def legend(ax, n):
    if n:
        ax.legend(
            loc="lower center",
            bbox_to_anchor=(0.5, 1.02),
            borderaxespad=0,
            ncol=min(3, n),
            handlelength=1.9,
            handletextpad=0.55,
            columnspacing=0.9,
        )


def check_scale(vals, scale):
    if scale == "log" and any(v <= 0 for v in vals if math.isfinite(v)):
        raise ValueError(
            "Log axis includes a nonpositive observation. Resolve before drawing."
        )


def draw(ax, kind, rows, a):
    selected = getattr(a, "palette", None)
    legacy = getattr(a, "typeface", "paper") == "legacy"
    colors = series_colors(selected, PALETTES[getattr(a, "style", "clean")])
    groups = ordered(rows, "series") if "series" in rows[0] else []
    if len(groups) > len(colors):
        raise ValueError(
            "Template supports six series per panel. Facet or adapt the source."
        )
    notes = []
    if kind in ("line", "ecdf"):
        for i, g in enumerate(groups):
            part = [r for r in rows if r["series"] == g]
            if kind == "line":
                pairs = sorted((number(r["x"]), number(r["y"], True)) for r in part)
                xs, ys = map(list, zip(*pairs))
                unique(xs)
                missing = sum(math.isnan(y) for y in ys)
                if missing == len(ys):
                    raise ValueError("No observed values in " + g)
                if missing:
                    notes.append(f"{g}: {missing} missing y, left as gaps")
                check_scale(xs, a.xscale)
                check_scale(ys, a.yscale)
                ax.plot(
                    xs,
                    ys,
                    marker=MARKERS[i],
                    ms=4 if len(xs) <= 25 else 2.2,
                    markeredgecolor="white",
                    markeredgewidth=0.38,
                    label=g,
                    color=colors[i],
                    ls=STYLES[i],
                )
            else:
                xs = np.sort([number(r["value"]) for r in part])
                check_scale(xs, a.xscale)
                xx, cnt = np.unique(xs, return_counts=True)
                ax.step(
                    np.r_[xx[0], xx],
                    np.r_[0, cnt.cumsum() / len(xs)],
                    where="post",
                    label=f"{g} (n={len(xs)})",
                    ls=STYLES[i],
                    color=colors[i],
                )
        if kind == "ecdf":
            ax.set_ylim(0, 1.025)
            ax.yaxis.set_major_formatter(PercentFormatter(1))
        grid(ax)
        legend(ax, len(groups))
    elif kind == "bars":
        categories = ordered(rows, "category")
        unique((r["series"], r["category"]) for r in rows)
        by = {(r["series"], r["category"]): number(r["value"]) for r in rows}
        if len(by) != len(groups) * len(categories):
            raise ValueError(
                "Incomplete categorical grid. Do not implicitly fill missing bars with zero."
            )
        step = 0.76 / len(groups)
        for i, g in enumerate(groups):
            ax.bar(
                np.arange(len(categories)) + (i - (len(groups) - 1) / 2) * step,
                [by[g, c] for c in categories],
                width=step * 0.89,
                color=colors[i],
                edgecolor="white",
                linewidth=0.38,
                hatch=["", "///", "...", "xx", "--", "++"][i],
                label=g,
            )
        ax.set_xticks(range(len(categories)), categories)
        ax.axhline(0, lw=0.55, color=AXIS)
        grid(ax)
        legend(ax, len(groups))
    elif kind == "interval":
        unique(r["label"] for r in rows)
        if not a.interval:
            raise ValueError(
                "Supply --interval with estimator and interval definition."
            )
        for i, r in enumerate(rows):
            l, p, h = (number(r[x]) for x in ("low", "estimate", "high"))
            if not l <= p <= h:
                raise ValueError("This template needs low <= estimate <= high")
            check_scale([l, p, h], a.xscale)
            ax.errorbar(
                p,
                i,
                xerr=[[p - l], [h - p]],
                fmt="o",
                color=colors[0],
                elinewidth=1,
                capsize=2,
                ms=5,
                mec="white",
                mew=0.6,
            )
        if a.reference is not None:
            check_scale([a.reference], a.xscale)
            ax.axvline(a.reference, ls="--", lw=0.8, color=AXIS, zorder=0)
        ax.set_yticks(range(len(rows)), ordered(rows, "label"))
        ax.set_ylim(len(rows) - 0.45, -0.55)
        if getattr(a, "layout", None) == "columns":
            from paper_marks import value_columns

            value_columns(
                ax, range(len(rows)),
                {"Estimate": [r["estimate"] for r in rows],
                 "Interval": [f'{r["low"]} to {r["high"]}' for r in rows]},
                bold=("Estimate",) if legacy else (), fontsize=7.4,
                header_weight="bold" if legacy else "normal",
            )
            notes.append(f"Interval definition for the caption: {a.interval}")
        else:
            ax.set_title(a.interval, pad=7)
        grid(ax, "x")
        ax.tick_params(axis="y", length=0)
        ax.spines["left"].set_visible(False)
    elif kind == "delta":
        unique(r["label"] for r in rows)
        table = []
        for row in rows:
            pair = []
            for field in ["before", "after"]:
                v = row[field]
                if v.lower() in MISSING:
                    pair.append(None)
                else:
                    val = Decimal(v)
                    if not val.is_finite() or not math.isfinite(float(val)):
                        raise ValueError("Need finite values for differences")
                    pair.append(val)
            a0, a1 = pair
            diff = a1 - a0 if None not in pair else None
            table.append((row["label"], a0, a1, diff))
        extent = max([abs(float(d)) for _, _, _, d in table if d is not None] or [0])
        if not extent or not math.isfinite(extent):
            raise ValueError("No finite nonzero difference. Prefer a table or text.")
        count = len(table)
        ax.set(xlim=(0, 100), ylim=(-0.7, count + 0.75))
        ax.set_axis_off()
        center = 74

        def label(x, y, text, **kw):
            return ax.text(x, y, text, ha="center", va="center", fontsize=7.2, **kw)

        head = a.conditions[1] + " − " + a.conditions[0]
        for xx, txt in zip([8, 25, 41, center], [a.xlabel or "", *a.conditions, head]):
            label(xx, count, txt, fontweight="bold" if legacy else "normal")
        ax.set_title(a.metric, pad=3)
        ax.hlines([count - 0.52, -0.52], 0.5, 99.5, colors=AXIS, linewidth=0.62)
        ax.vlines(center, -0.52, count - 0.52, colors=AXIS, linewidth=0.62)
        for i, (key, a0, a1, diff) in enumerate(table):
            y = count - 1 - i
            if i:
                ax.hlines(y + 0.5, 0.5, 99.5, colors=GRID, linewidth=0.43)
            label(8, y, key)
            for x, val in [(25, a0), (41, a1)]:
                label(x, y, "—" if val is None else str(val))
            if diff is None:
                label(center + 5, y, "—")
                notes.append(key + ": unavailable difference (missing observation)")
                continue
            signed = 12 * float(diff) / extent
            if signed:
                ax.barh(
                    y,
                    signed,
                    height=0.37,
                    left=center,
                    color=colors[int(diff > 0) if selected is None else int(diff < 0)],
                    edgecolor="none",
                )
            else:
                ax.plot(center, y, "o", color=AXIS, ms=3)
            val = str(diff) if not diff else format(diff, "+")
            ax.text(
                center + signed + (1.35 if diff >= 0 else -1.35),
                y,
                val.replace("-", "−"),
                va="center",
                ha="left" if diff >= 0 else "right",
                fontsize=7.2,
            )
    elif kind == "paired":
        unique(r["id"] for r in rows)
        for r in rows:
            pair = [number(r[key]) for key in ("before", "after")]
            check_scale(pair, a.yscale)
            ax.plot([0, 1], pair, color="#8798A3", lw=0.74, alpha=0.75, zorder=1)
            for i, y in enumerate(pair):
                ax.plot(
                    i,
                    y,
                    marker=MARKERS[i],
                    color=colors[i],
                    ms=4.2,
                    mec="white",
                    mew=0.4,
                    zorder=2,
                )
        ax.set_xticks([0, 1], a.conditions)
        ax.set_xlim(-0.24, 1.24)
        grid(ax)
    elif kind == "scatter":
        unique(r["label"] for r in rows)
        points = {r["label"]: (number(r["x"]), number(r["y"])) for r in rows}
        labels = getattr(a, "label", None)
        if labels is not None and set(labels) - set(points):
            raise ValueError("Unknown point name in --label")
        if labels is None and len(points) > 8:
            notes.append(
                "Dense scatter: all points drawn. Provide --label for selected names and retain the source key."
            )
            labels = []
        labels = list(points) if labels is None else list(dict.fromkeys(labels))
        for name, (x, y) in points.items():
            check_scale([x], a.xscale)
            check_scale([y], a.yscale)
            emphasis = name in labels
            ax.scatter(
                x,
                y,
                s=19 if emphasis else 12,
                color=colors[0] if emphasis or not labels else "#8996A0",
                zorder=3 if emphasis else 2,
            )
        ax.margins(x=0.19, y=0.22)
        grid(ax)
    elif kind in ("counts", "heatmap"):
        names, cols = ordered(rows, "row"), ordered(rows, "column")
        unique((r["row"], r["column"]) for r in rows)
        if len(rows) != len(names) * len(cols):
            raise ValueError(
                "Supply an explicit row per cell. Use blank entries for missing data."
            )
        z = np.full((len(names), len(cols)), np.nan)
        labels = {}
        for r in rows:
            ix = (names.index(r["row"]), cols.index(r["column"]))
            if kind == "counts":
                if all(r[k].lower() in MISSING for k in ("k", "n")):
                    continue
                k, n = int(r["k"]), int(r["n"])
                if not (0 <= k <= n and n > 0):
                    raise ValueError("Counts must satisfy 0 <= k <= n, n > 0")
                z[ix] = k / n
                labels[ix] = f"{k}/{n}"
            else:
                z[ix] = number(r["value"], True)
                if math.isfinite(z[ix]):
                    labels[ix] = r["value"]
        if not labels:
            raise ValueError("No observed cells")
        if len(labels) < z.size:
            notes.append("Em dash = missing, excluded from the color scale")
        if kind == "counts":
            norm = Normalize(0, 1)
        elif a.center is not None:
            extent = max(abs(np.nanmin(z) - a.center), abs(np.nanmax(z) - a.center))
            if extent == 0:
                raise ValueError(
                    "Constant values at the requested center. Use a table."
                )
            norm = TwoSlopeNorm(a.center, a.center - extent, a.center + extent)
        else:
            if np.nanmin(z) == np.nanmax(z):
                raise ValueError("Constant heatmap. Use a table or text.")
            norm = Normalize(np.nanmin(z), np.nanmax(z))
        cm = continuous(selected, centered=a.center is not None).with_extremes(
            bad="#EFF1F2"
        )
        im = ax.imshow(z, norm=norm, cmap=cm, interpolation="nearest", aspect="auto")
        for i, j in np.ndindex(z.shape):
            rgb = (
                np.array(im.cmap(im.norm(z[i, j]))[:3])
                if (i, j) in labels
                else np.ones(3)
            )
            lum = np.sum(
                np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
                * [0.2126, 0.7152, 0.0722]
            )
            ax.text(
                j,
                i,
                labels.get((i, j), "—"),
                color="white" if lum < 0.18 else "#101618",
                ha="center",
                va="center",
                fontsize=7.2,
            )
        ax.set_xticks(range(len(cols)), cols)
        ax.set_yticks(range(len(names)), names)
        ax.tick_params(length=0, pad=5)
        for i in range(1, len(names)):
            ax.axhline(i - 0.5, lw=1, color="white")
        for j in range(1, len(cols)):
            ax.axvline(j - 0.5, lw=1, color="white")
        for s in ax.spines.values():
            s.set_visible(False)
        bar = ax.figure.colorbar(im, ax=ax, aspect=22, pad=0.045)
        bar.set_label(a.metric)
        if kind == "counts":
            bar.ax.yaxis.set_major_formatter(PercentFormatter(1))
    if a.xscale != "linear":
        ax.set_xscale(a.xscale)
    if a.yscale != "linear":
        ax.set_yscale(a.yscale)
    if kind in ("line", "scatter", "ecdf", "interval") and a.xscale == "linear":
        ax.xaxis.set_major_locator(MaxNLocator(5))
    if kind in ("line", "scatter", "bars", "paired") and a.yscale == "linear":
        ax.yaxis.set_major_locator(MaxNLocator(5))
    if kind == "line":
        set_ticks(ax, rows, a, notes)
    if kind != "delta":
        ax.set(xlabel=a.xlabel or "", ylabel=a.ylabel or "")
    if kind == "scatter" and labels:
        placer = LabelPlacer(ax)
        for name in labels:
            placer.add(points[name], name, fontsize=7)
        if placer.unplaced:
            raise ValueError(
                "No clear position for "
                + ", ".join(placer.unplaced)
                + ". Select fewer --label names, use a separate key, or increase space."
            )
    return notes


def set_ticks(ax, rows, a, notes):
    if a.xticks != "axis":
        xt = sorted({number(r["x"]) for r in rows})
        coords = np.log10(xt) if a.xscale == "log" else np.array(xt)
        sparse = (
            1 < len(xt) <= 7
            and min(np.diff(coords)) / (coords[-1] - coords[0]) >= 0.095
        )
        if sparse or a.xticks == "data":
            names = [str(int(x)) if x.is_integer() else str(x) for x in xt]
            ax.set_xticks(xt, names)
            ax.xaxis.set_minor_locator(NullLocator())
        elif len(xt) <= 7:
            notes.append(
                "Uneven x positions. Inspect actual sample ticks, panel width and horizontal scale."
            )


def trend_figure(a, rows, groups):
    from layouts import trend

    series = []
    clean = []
    notes = []
    for name in groups:
        block = [r for r in rows if r["series"] == name]
        pts = []
        for r in block:
            x = number(r["x"])
            y = number(r["y"], True)
            pts.append((x, y))
            clean.append(
                {"series": name, "x": x, "y": r["y"] if np.isfinite(y) else None}
            )
        xs, ys = np.array(sorted(pts)).T
        unique(xs)
        check_scale(xs, a.xscale)
        check_scale(ys, a.yscale)
        finite = np.isfinite(ys)
        if not finite.any():
            raise ValueError("No measurements for " + name)
        if not finite.all():
            notes.append(name + ": missing observations left as gaps")
        series.append((name, xs, ys))
    return trend(
        a, groups, series, clean, notes, lambda ax: set_ticks(ax, rows, a, notes)
    )


def compare_intervals(a, rows):
    from layouts import interval_panels, layout_palette

    panels = ordered(rows, "panel")
    labels = ordered(rows, "label")
    if not (a.interval or "").strip():
        raise ValueError("Provide --interval with the estimator and range definition.")
    unique((r["panel"], r["label"]) for r in rows)
    estimates = {}
    for r in rows:
        lo, mid, hi = [number(r[k]) for k in ("low", "estimate", "high")]
        if not lo <= mid <= hi:
            raise ValueError("Expected low <= estimate <= high.")
        check_scale([lo, mid, hi], a.xscale)
        estimates[(r["panel"], r["label"])] = (lo, mid, hi)
    if len(estimates) != len(panels) * len(labels):
        raise ValueError(
            "Need all panel-label combinations. Do not silently impute missing values."
        )
    if a.reference is not None:
        check_scale([a.reference], a.xscale)
    f, notes = interval_panels(a, panels, labels, estimates)
    return f, notes, layout_palette(a)[: len(panels)]


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("kind", choices=SCHEMA)
    ap.add_argument("csv", type=Path)
    ap.add_argument(
        "--layout",
        choices=("default", "direct", "aligned", "grouped", "facets", "columns"),
        default="default",
        help="Line: direct or aligned. Interval: columns for exact values, grouped or facets for a panel column.",
    )
    ap.add_argument(
        "--delta-unit", help="Original unit for aligned differences (e.g. ms)"
    )
    ap.add_argument(
        "--focus-x",
        type=float,
        help="Label two observed values at an explicit measured x for the direct layout",
    )
    ap.add_argument(
        "--zero",
        action="store_true",
        help="Include zero on the main linear y axis of direct or aligned",
    )

    ap.add_argument("--out", type=Path, required=True, help="A new folder per revision")
    for name in ("xlabel", "ylabel", "metric", "interval"):
        ap.add_argument("--" + name)
    ap.add_argument("--conditions", nargs=2, default=["Before", "After"])
    ap.add_argument(
        "--xticks",
        choices=("auto", "data", "axis"),
        default="auto",
        help="Line x ticks: use sparse values, all measurements, or the axis locator.",
    )
    ap.add_argument(
        "--center", type=float, help="Meaningful zero/center of a diverging heatmap"
    )
    ap.add_argument(
        "--reference", type=float, help="Vertical reference line on an interval plot"
    )
    ap.add_argument("--xscale", choices=["linear", "log"], default="linear")
    ap.add_argument("--yscale", choices=["linear", "log"], default="linear")
    ap.add_argument("--palette", choices=SCHEMES, help="Override colors without changing layout")
    ap.add_argument("--typeface", choices=["paper", "legacy"], default="paper",
                    help="Regular paper typography or original style-dependent defaults")
    ap.add_argument("--style", choices=["auto", *PALETTES], default="auto")
    ap.add_argument(
        "--label",
        action="append",
        help="Directly label this scatter point. Repeat for a small selection. All points stay visible.",
    )
    ap.add_argument(
        "--note", default="", help="Unit, estimator, exclusions, computation notes"
    )
    ap.add_argument("--width-mm", type=float, required=True)
    ap.add_argument("--height-mm", type=float, default=59)
    ap.add_argument("--min-pt", type=float, default=6.5)
    a = ap.parse_args()
    if a.style == "auto":
        a.style = PREFER.get(a.kind, "clean")
    if a.label is not None and a.kind != "scatter":
        ap.error("--label is for scatter")
    try:
        if not (20 <= a.width_mm <= 600 and 20 <= a.height_mm <= 600):
            raise ValueError("The template takes 20–600 mm per side")
        custom = a.layout in ("direct", "aligned")
        by_panel = a.layout in ("grouped", "facets")
        if a.layout == "columns" and a.kind != "interval":
            raise ValueError("Columns layout takes single-panel interval data")
        if by_panel and a.kind != "interval":
            raise ValueError("Grouped and facets layouts take interval data")
        if custom and a.kind != "line":
            raise ValueError("Direct and aligned layouts are for line plots")
        if a.focus_x is not None and (
            a.layout != "direct" or not math.isfinite(a.focus_x)
        ):
            raise ValueError("--focus-x requires a measured x and the direct layout")
        if a.zero and not custom:
            raise ValueError("--zero requires a direct or aligned layout")
        if (a.layout == "aligned") != bool((a.delta_unit or "").strip()):
            raise ValueError("Use --delta-unit only and always for an aligned layout.")
        if a.xticks != "auto" and a.kind != "line":
            raise ValueError("--xticks applies to line only")
        if a.kind == "delta" and a.conditions[0] == a.conditions[1]:
            raise ValueError("Distinct conditions required for delta")
        if a.kind in ("heatmap", "counts", "delta") and not a.metric:
            raise ValueError("Supply a --metric for the measurement")
        if a.kind in ("line", "scatter", "ecdf", "interval") and not a.xlabel:
            raise ValueError("Supply --xlabel with units")
        if a.kind in ("line", "scatter", "bars", "paired", "ecdf") and not a.ylabel:
            raise ValueError("Supply --ylabel with units")
        if a.xscale == "log" and a.kind not in ("line", "ecdf", "scatter", "interval"):
            raise ValueError("xscale requires a numeric horizontal axis")
        if a.yscale == "log" and a.kind not in ("line", "paired", "scatter"):
            raise ValueError("yscale incompatible with this encoding")
        for name, kind in [("center", "heatmap"), ("reference", "interval")]:
            value = getattr(a, name)
            if value is not None and (a.kind != kind or not math.isfinite(value)):
                raise ValueError(
                    "--" + name + " requires a finite number and kind " + kind
                )
        binary = a.csv.read_bytes()
        rows = read_data(binary, a.kind, by_panel)
        # A non-Latin path or provenance note does not imply CJK text on the page.
        visible_text = [
            a.xlabel,
            a.ylabel,
            a.interval,
            a.metric,
            a.delta_unit,
            *a.conditions,
        ]
        visible_text.extend(v for r in rows for v in r.values())
        language = any(re.search(r"[\u3400-\u9fff]", s or "") for s in visible_text)
        with style(a.style, language, compact=custom or by_panel,
                   palette=a.palette, typeface=a.typeface) as active_colors:
            series = ordered(rows, "series") if "series" in rows[0] else []
            if by_panel:
                f, notes, palette = compare_intervals(a, rows)
            elif custom:
                from layouts import layout_palette

                f, notes = trend_figure(a, rows, series)
                palette = layout_palette(a)[: len(series)]
            else:
                f, ax = plt.subplots(
                    figsize=(a.width_mm / 25.4, a.height_mm / 25.4),
                    layout="constrained",
                )
                notes = draw(ax, a.kind, rows, a)
                palette = (
                    None
                    if a.kind in ("counts", "heatmap")
                    else active_colors[
                        : len(series) or (2 if a.kind in ("paired", "delta") else 1)
                    ]
                )
            provenance = {
                "source": a.csv.name,
                "sha256": hashlib.sha256(binary).hexdigest(),
                "rows": len(rows),
                "settings": {
                    k: v for k, v in vars(a).items() if k not in ("csv", "out")
                },
                "notes": notes,
                "transform": {
                    "delta": "after minus before for each complete row, not paired inference",
                    "counts": "color=k/n; print k/n",
                    "ecdf": "empirical CDF by series",
                    "line": (
                        "ascending x per series; NaN breaks path"
                        + (
                            "; bottom = second minus first, matched x only"
                            if a.layout == "aligned"
                            else ""
                        )
                    ),
                }.get(a.kind, "supplied measurements"),
            }
            result = publish(f, a.out, provenance, min_pt=a.min_pt, colors=palette)
            plt.close(f)
        checks = result.get("palette_screen", {})
        palette_review = {
            k: checks[k]["review_count"]
            for k in ("contrast_screen", "grayscale_screen")
            if k in checks
        }
        print(
            json.dumps(
                {
                    "palette_review": palette_review,
                    "annotation_review": result["annotation_review"],
                    "marker_warnings": result["marker_warnings"],
                    "marker_locations": result["marker_locations"][:3],
                    "folder": str(a.out),
                    "notes": notes,
                    "review": result["findings"],
                    "proof": result.get("proof"),
                },
                ensure_ascii=False,
            )
        )
        if result["findings"]:
            return 2
    except (OSError, ValueError, csv.Error, InvalidOperation) as exc:
        ap.error(str(exc))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
