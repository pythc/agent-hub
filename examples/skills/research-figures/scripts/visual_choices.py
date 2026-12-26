"""Local visual directions. Names denote reading tasks, never journal requirements."""

CLASSIC = ("#00595F", "#BC4827", "#58548E", "#82600B", "#416597", "#633C55")
PALETTES = {
    "clean": CLASSIC,
    "serif": CLASSIC,
    "frontier": ("#93304C", "#394668", "#765992", "#317779", "#A16521", "#394B4F"),
    "paired": ("#283038", "#C24624", "#415892", "#7C4473", "#7E610D", "#267059"),
    "samples": ("#3C528C", "#A66219", "#277360", "#92466B", "#744B3C", "#43454B"),
    "trajectory": ("#174C85", "#A62F62", "#527539", "#9D591E", "#5B4989", "#277573"),
    "estimate": ("#156850", "#60417C", "#AD5527", "#3E5F8D", "#7A373E", "#655C28"),
}
PREFER = {
    "line": "trajectory",
    "paired": "paired",
    "delta": "paired",
    "interval": "estimate",
    "ecdf": "samples",
    "scatter": "frontier",
    "bars": "samples",
}
GROUPS = {
    "frontier": ("size-quality", "speed-quality", "budget-minima", "scale-laws"),
    "trajectory": (
        "load-grid",
        "training-vs-test",
        "training-tokens",
        "resource-sweep",
        "ablation-curves",
        "latency-cdf",
        "table-curve",
    ),
    "samples": ("raw-samples", "replicate", "profile", "task-bars"),
    "paired": ("paired-change", "paired-equality"),
    "estimate": ("interval-rank", "method-bars"),
}
PRINCIPLE = {
    "frontier": "让全部观测作为灰色背景，只突出决策边界和少数可选点。精确型号很多时把名字与数值排在图旁，别盖在点上。",
    "trajectory": "优先看峰谷出现的顺序，用线型和共享轴对齐不同条件。空白少时只点出关键时段，精确数值放图注。",
    "samples": "优先看分布与重叠。共用数值轴，个体点清楚可辨，汇总线克制。组名已在轴上时不再重复图例。",
    "paired": "细线保留个体关系，方向例外用一种强调色或形状。只保留回答问题所需的汇总统计。",
    "estimate": "点和区间共用轴与行序，突出基准，数值列按小数位对齐。",
}


def direction(entry_id, recipe=None):
    by_recipe = {
        "paired": "paired",
        "delta": "paired",
        "range": "estimate",
        "cdf": "samples",
        "hist": "samples",
        "box": "samples",
        "density": "samples",
        "frontier": "frontier",
        "bubble": "frontier",
        "iso": "frontier",
        "se": "trajectory",
        "band": "trajectory",
        "grid": "trajectory",
        "slo": "trajectory",
    }
    return next(
        (k for k, ids in GROUPS.items() if entry_id in ids), by_recipe.get(recipe)
    )


def settings(name, *, legacy=False):
    if name in ("clean", "serif"):
        return {}
    cfg = {
        "axes.titleweight": "normal",
        "axes.titlesize": 8.6,
        "axes.titlepad": 6.5,
        "axes.labelpad": 4,
        "axes.edgecolor": "#46484B",
        "axes.labelcolor": "#23252C",
        "axes.linewidth": 0.55,
        "text.color": "#23252C",
        "xtick.color": "#3D4147",
        "ytick.color": "#3D4147",
        "axes.grid": False,
    }
    if name == "paired":
        cfg.update(
            {
                "axes.spines.left": True,
                "lines.linewidth": 0.82,
                "lines.markersize": 3.5,
                "xtick.major.size": 0,
                "axes.titleweight": "bold" if legacy else "normal",
            }
        )
    elif name == "samples":
        cfg.update(
            {
                "axes.spines.bottom": False,
                "xtick.major.size": 0,
                "lines.markersize": 3.3,
                "lines.linewidth": 0.9,
                "axes.titlesize": 9,
                "axes.titlelocation": "center",
            }
        )
    elif name == "trajectory":
        cfg.update(
            {
                "axes.spines.left": False,
                "ytick.major.size": 0,
                "lines.linewidth": 1.42,
                "axes.grid": True,
                "axes.grid.axis": "y",
                "grid.color": "#D9DDE3",
                "grid.linewidth": 0.38,
                "axes.titleweight": "bold" if legacy else "normal",
                "axes.titlesize": 8.4,
            }
        )
    elif name == "frontier":
        cfg.update(
            {
                "axes.spines.left": True,
                "lines.linewidth": 1.12,
                "lines.markersize": 3.8,
                "axes.titleweight": "bold" if legacy else "normal",
                "xtick.direction": "out",
                "ytick.direction": "out",
            }
        )
    elif name == "estimate":
        cfg.update(
            {
                "axes.spines.left": False,
                "ytick.major.size": 0,
                "axes.grid": True,
                "axes.grid.axis": "x",
                "grid.color": "#DEDCD6",
                "lines.markersize": 4.6,
            }
        )
    return cfg
