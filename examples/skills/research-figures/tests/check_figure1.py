"""Local reference routing and illustrated paper layouts. No saved votes or model calls."""

import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from xml.etree import ElementTree

from figure1 import FigureOne
from matplotlib import rc_context
from paper_palette import SCHEMES
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]


def query(*args, bad=False):
    result = subprocess.run(
        [
            sys.executable,
            "-B",
            str(ROOT / "scripts/find_reference.py"),
            *args,
            "--json",
        ],
        text=True,
        capture_output=True,
        check=False,
        env={**os.environ, "RESEARCH_FIGURES_NO_PREFS": "1"},
    )
    if bad:
        assert result.returncode == 2 and "--figure1" in result.stderr, result
        return None
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def check_routing():
    author = query("Fig. 1 方法总览", "--author", "--figure1", "--width-mm", "92")
    assert author["references"] == [] and author["author"]["width_mm"] == 92
    board = author["author"]["figure1"]
    assert not board["missing"] and Path(board["guide"]).is_file()
    assert [e["layout"] for e in board["examples"]] == list("ABC")
    with Image.open(board["b_demo"]) as demo:
        assert demo.width > 2 * demo.height
        demo.verify()
    for ex in board["examples"]:
        with Image.open(ex["image"]) as pic:
            assert pic.width >= 750 and pic.height >= 600
            pic.verify()
    assert [e["id"] for e in query("ResNet Fig. 1")] == ["training-vs-test"]
    plain = query("training error", "--author")
    assert plain["references"] and "figure1" not in plain["author"]
    query("匿名评图", "--figure1", bad=True)
    query("subject", "--author", "--list", "--figure1", bad=True)


def check_layouts():
    boards = {
        "A": ["Before", "After"],
        "B": ["Input", "Change", "Output"],
        "C": ["Input", "Change", "Output"],
    }
    with (
        TemporaryDirectory() as tmp,
        rc_context({"font.weight": "bold", "savefig.bbox": "tight"}),
    ):
        for layout, labels in boards.items():
            for palette in SCHEMES:
                f = FigureOne(layout, palette=palette)
                zones = f.frame(labels)
                x, y, _w, _h = zones[0]
                cy = y + 64
                f.page(x + 29, cy)
                f.arrow(x + 51, cy, x + 88, cy)
                f.folder(x + 125, cy, "one")
                f.bent(x + 155, cy, x + 177, cy + 5, "two")
                f.ledger(x + 196, cy, 0.94, "one", "S")
                if layout == "A":
                    f.person(26, 29, laptop=True)
                    f.bubble(150, 28, 130, 30, "ink")
                    f.text(150, 28, "Review?")
                    f.avatar(275, 29, "jade", "X")
                    f.files(348, 29)
                    f.shield(407, 30)
                if layout == "B":
                    f.cloud(115, 150, 175, 120, "one")
                    f.lens(110, 148)
                    f.clip(296, 80)
                    f.wedge(296, 128, down=True)
                assert f.inks["one"] == SCHEMES[palette][0]
                assert all(t.get_fontweight() == "normal" for t in f.ax.texts)
                findings = f.review()
                assert not findings, (layout, palette, findings)
                if palette == "harbor":
                    out = Path(tmp) / layout
                    assert not f.save(out)
                    with Image.open(out / "proof.png") as im:
                        assert abs(im.width - f.width_mm / 25.4 * 180) < 1
                    assert (out / "figure.pdf").read_bytes().startswith(b"%PDF")
                    assert (
                        ElementTree.parse(out / "figure.svg")
                        .getroot()
                        .tag.endswith("svg")
                    )
                    assert (out / "figure.png").stat().st_size > 0
                    try:
                        f.save(out)
                    except FileExistsError:
                        pass
                    else:
                        raise AssertionError("Overwriting a draft")
    for heights in [(82, 110, 86), (88, 113, 87), (90, 120)]:
        for palette in SCHEMES:
            f, zones = FigureOne.compact_b(
                heights, palette=palette, dashed=palette != "graphite"
            )
            assert [h for _, _, _, h in zones] == list(heights)
            assert zones[-1][1] + zones[-1][3] + 12 == f.h
            assert all(
                y + h + 8 == next_zone[1]
                for (_, y, _, h), next_zone in zip(zones, zones[1:])
            )
            assert not f.review()
    for heights in [(), (0,), (-3, 80), (float("nan"),), (float("inf"),)]:
        try:
            FigureOne.compact_b(heights)
        except ValueError:
            pass
        else:
            raise AssertionError("Invalid heights accepted")
    f = FigureOne("A")
    f.tab(25, 6, 48, 24, "one", "Method with a very long name")
    f.text(250, 80, "overlaps")
    f.text(250, 80, "same place")
    f.text(-10, 40, "tiny", 5)
    f.text(210, 140, "\U0010ffff")
    notes = " ".join(f.review())
    assert "missing from font" in notes
    assert all(k in notes for k in ("outside tab", "outside page", "overlap", "pt")), (
        notes
    )


if __name__ == "__main__":
    check_routing()
    check_layouts()
    print(
        "Passed local examples, paper lookup, 18 standard and 18 compact layout/palette pairs, three exports, review and overwrite checks"
    )
