import io
import json
import sys
import tempfile
from contextlib import redirect_stdout
from pathlib import Path
from types import SimpleNamespace

from figure_tools import check_figure, style
from layouts import layout_palette
from matplotlib import pyplot as plt
from matplotlib.colors import to_hex, to_rgb
from palette_pairs import palette_pairs
from paper_design import Design, init, save
from paper_marks import value_columns
from paper_palette import SCHEMES, continuous
from render import main
from visual_choices import PALETTES

old = plt.rcParams.copy()
with plt.rc_context(
    {"font.weight": "bold", "axes.titleweight": "bold", "axes.labelweight": "bold"}
):
    for d in PALETTES:
        for k, v in SCHEMES.items():
            with style(d, palette=k) as colors:
                assert plt.rcParams["font.family"][0] == "STIXGeneral"
                assert (
                    colors == v == layout_palette(SimpleNamespace(style=d, palette=k))
                )
                assert plt.rcParams["axes.prop_cycle"].by_key()["color"] == list(v)
                assert all(
                    plt.rcParams[field] == "normal"
                    for field in (
                        "font.weight",
                        "axes.titleweight",
                        "axes.labelweight",
                        "figure.titleweight",
                        "figure.labelweight",
                    )
                )
        assert plt.rcParams["font.weight"] == "bold"
assert plt.rcParams["font.family"] == old["font.family"]
for k, v in SCHEMES.items():
    assert len(set(v)) == 6

    def contrast(c):
        return 1.05 / (
            0.05
            + sum(
                (t / 12.92 if t <= 0.04045 else ((t + 0.055) / 1.055) ** 2.4) * w
                for t, w in zip(to_rgb(c), [0.2126, 0.7152, 0.0722])
            )
        )

    print(k, round(min(map(contrast, v)), 2), palette_pairs(v[:2])[0], flush=True)
    assert min(map(contrast, v)) >= 4.5
    assert to_hex(continuous(k)(1.0)).upper() == v[0]
    assert to_hex(continuous(k, centered=True)(0.0)).upper() == (
        v[1] if k != "graphite" else "#FAFAFA"
    )
    assert to_hex(continuous(k, centered=True)(1.0)).upper() == v[0]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "DESIGN.md"
        save(path, init(["first", "second"], k))
        design = Design(path)
        with design.context():
            assert (
                plt.rcParams["font.family"][0] == "STIXGeneral"
                and design.marks("second")["color"] == v[1]
            )
with style("clean", typeface="legacy") as colors:
    assert plt.rcParams["axes.titleweight"] == "bold" and colors == PALETTES["clean"]
for kwargs in [dict(palette="bad"), dict(typeface="bogus")]:
    try:
        with style(**kwargs):
            pass
    except ValueError:
        pass
    else:
        raise AssertionError
with style("trajectory", palette="iris"):
    fig, ax = plt.subplots()
    ax.set_title("Data")
    ax.set_xlabel("Samples")
    ax.plot([0, 1], [2, 4])
    columns = value_columns(ax, [2, 4], {"u": ["2", "4"]})
    assert all(
        t.get_fontweight() == "normal" for t in [columns["u"][0], *columns["u"][1]]
    )
    rep = check_figure(fig)
    assert all(x["weight"] == "normal" for x in rep["typography"])
    ax.text(0.5, 3, "Allowed custom weight", weight="bold")
    assert any(x["weight"] == "bold" for x in check_figure(fig)["typography"])
    plt.close(fig)
print("42 style combinations, charts, palettes, type report and saved design passed")
data = {
    "line": "series,x,y\nA,1,2\nA,2,3\nA,3,5\nB,1,6\nB,2,5\nB,3,7\n",
    "heatmap": "row,column,value\nApple,C,1\nApple,D,0\nPear,C,-1\nPear,D,\n",
    "counts": "row,column,k,n\nApple,C,0,8\nApple,D,3,10\nPear,C,3,5\nPear,D,,\n",
    "delta": "label,before,after\nA,1.1,1.5\nB,2.2,1.9\n",
    "interval": "label,estimate,low,high\nX,2,1,3\nY,4,3,5\n",
    "bars": "series,category,value\nX,A,1\nX,B,2\nY,A,3\nY,B,4\n",
}
for i, (kind, pal, opt) in enumerate(
    [
        ("line", "pine", "--xlabel Step --ylabel Test"),
        ("heatmap", "iris", "--metric Diff --center 0"),
        ("counts", "ochre", "--metric Events"),
        ("delta", "harbor", "--metric Delta"),
        ("interval", "garnet", "--xlabel Mean --interval Range --layout columns"),
        ("bars", "graphite", "--ylabel Count"),
        ("line", "iris", "--xlabel X --ylabel Y --layout direct"),
    ]
):
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "data.csv"
        src.write_text(data[kind])
        dest = Path(tmp) / "out"
        sys.argv = [
            "render.py",
            kind,
            str(src),
            "--out",
            str(dest),
            "--width-mm",
            "165",
            "--height-mm",
            "85",
            "--palette",
            pal,
            *opt.split(),
        ]
        with redirect_stdout(io.StringIO()):
            code = main()
        v = json.loads((dest / "review.json").read_text())
        print(kind, pal, code, v["findings"][:1], flush=True)
        assert all(
            x["weight"] == "normal" and "STIXGeneral" in x["requested_family"]
            for x in v["typography"]
        )
        assert (dest / "figure.pdf").stat().st_size > 1000
        if kind not in ("heatmap", "counts"):
            assert SCHEMES[pal][0].lower() in (dest / "figure.svg").read_text().lower()
        assert code in (None, 0)
