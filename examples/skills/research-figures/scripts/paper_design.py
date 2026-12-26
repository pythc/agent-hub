"""Optional, explicit project style. Read only a fenced JSON block, never executable code."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import re
from pathlib import Path

import matplotlib as mpl
from matplotlib.colors import to_hex
from matplotlib.markers import MarkerStyle
from paper_palette import PAPER_FACE, SCHEMES, regular_type

BLOCK = re.compile(
    r"^~~~roppo-figure[ \t]*\n(.*?)^~~~[ \t]*$", re.MULTILINE | re.DOTALL
)
# Starter combinations. Keys in a saved project have concrete values, never cycle indices.
STARTERS = {
    **SCHEMES,
    "mist": ("#356689", "#945534", "#28796F", "#755279", "#596575", "#856717"),
    "ink": ("#174C65", "#49535F", "#553D54", "#2B655B", "#8B482D", "#605993"),
}
MARKS = ("o", "s", "^", "D", "v", "P")
DASHES = ("-", "--", "-.", ":")


def unique(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f"Repeated design key {key!r}")
        obj[key] = value
    return obj


def color(value):
    if not isinstance(value, str) or not re.fullmatch(r"#[0-9a-fA-F]{6}", value):
        raise ValueError("Expected opaque #RRGGBB")
    return to_hex(value)


def text(value):
    if not isinstance(value, str) or not value.strip() or value.strip() != value:
        raise ValueError("Expected nonempty text without outer whitespace")
    return value


def validate(doc):
    if not isinstance(doc, dict) or set(doc) != {"version", "series", "type", "grid"}:
        raise ValueError("Expected version, series, type and grid")
    if type(doc["version"]) is not int or doc["version"] != 1:
        raise ValueError("Unsupported design version")
    color(doc["grid"])
    t = doc["type"]
    if not isinstance(t, dict) or set(t) != {"family", "size_pt"}:
        raise ValueError("Expected family and size_pt")
    text(t["family"])
    size = t["size_pt"]
    if type(size) not in (int, float) or not math.isfinite(size) or size <= 0:
        raise ValueError("Invalid type size")
    if not isinstance(doc["series"], dict) or not doc["series"]:
        raise ValueError("Give the method IDs explicitly")
    for key, item in doc["series"].items():
        if text(key).startswith("_"):
            raise ValueError("Use a public series ID")
        if not isinstance(item, dict) or set(item) != {"color", "marker", "linestyle"}:
            raise ValueError(f"{key}: specify color, marker, linestyle")
        color(item["color"])
        MarkerStyle(text(item["marker"]))
        if item["linestyle"] not in DASHES:
            raise ValueError(f"{key}: use one of {DASHES}")


def init(names, preset="mist"):
    palette = STARTERS[preset]
    if len(names) != len(set(names)) or len(names) > len(palette):
        raise ValueError(
            "Starter needs distinct IDs (up to six). Edit the file for more."
        )
    doc = {
        "version": 1,
        "type": {"family": PAPER_FACE, "size_pt": 8},
        "grid": "#dfe5ea",
        "series": {},
    }
    for i, name in enumerate(names):
        doc["series"][name] = {
            "color": palette[i],
            "marker": MARKS[i],
            "linestyle": DASHES[i % len(DASHES)],
        }
    validate(doc)
    return doc


def save(path, doc):
    validate(doc)
    body = json.dumps(doc, ensure_ascii=False, indent=2, allow_nan=False)
    with Path(path).open("x", encoding="utf-8") as f:
        f.write(
            "# Figure design\n\nUse a stable ID per method across panels. "
            "Document local exceptions outside this block.\n\n~~~roppo-figure\n"
            + body
            + "\n~~~\n"
        )


class Design:
    def __init__(self, path):
        blocks = BLOCK.findall(Path(path).read_text(encoding="utf-8"))
        if len(blocks) != 1:
            raise ValueError("Provide one ~~~roppo-figure block in the selected file")
        doc = json.loads(blocks[0], object_pairs_hook=unique)
        validate(doc)
        self.doc = doc
        self.used = {}

    @property
    def sha256(self):
        validate(self.doc)
        return hashlib.sha256(json.dumps(self.doc, sort_keys=True).encode()).hexdigest()

    def context(self):
        t = self.doc["type"]
        return mpl.rc_context(
            {
                "font.family": [t["family"]],
                "font.size": t["size_pt"],
                **(regular_type() if t["family"] == PAPER_FACE else {}),
                "grid.color": self.doc["grid"],
            }
        )

    def marks(self, key, kind="line", **changes):
        """Return Matplotlib kwargs. Use a stable ID even for translated display labels."""
        fields = {
            "line": ("color", "marker", "linestyle"),
            "bar": ("color",),
            "scatter": ("color", "marker"),
        }[kind]
        reg = self.doc["series"][key]
        options = {k: reg[k] for k in fields}
        options["label"] = key
        options.update(changes)
        label = str(options["label"])
        if self.used.setdefault(label, key) != key:
            self.used[label] = None
        return options

    def review(self, coverage, exceptions=None):
        """Compare the submitted artist styles with the paper. No automatic restyling."""
        issues, observed, unmatched = [], set(), set()
        for row in coverage:
            for item in row["marks"]:
                label = item["id"]
                key = self.used.get(label, label)
                if key not in self.doc["series"]:
                    unmatched.add(label)
                    continue
                observed.add(key)
                registered = self.doc["series"][key]
                for field in ("color", "marker", "linestyle"):
                    if field not in item:
                        continue
                    actual, expected = item[field], registered[field]
                    if field == "color":
                        expected = color(expected)
                    if actual != expected:
                        issues.append(
                            {
                                "panel": row["panel"],
                                "id": key,
                                "field": field,
                                "expected": expected,
                                "observed": actual,
                                "reason": (exceptions or {}).get(key),
                            }
                        )
        return {
            "design_sha256": self.sha256,
            "observed_ids": sorted(observed),
            "unmatched_labels": sorted(unmatched),
            "differences": issues,
            "exceptions": exceptions or {},
        }


def merge(paths):
    """Union explicitly selected, compatible snapshots. Resolve divergent edits by hand."""
    doc = None
    for path in paths:
        other = Design(path).doc
        if doc is None:
            doc = other
            continue
        for key in ("grid", "type"):
            if doc[key] != other[key]:
                raise ValueError(f"Resolve project {key} differences before merging")
        for key, row in other["series"].items():
            if doc["series"].setdefault(key, row) != row:
                raise ValueError(
                    f"Resolve conflicting style for {key!r} before merging"
                )
    return doc


def main():
    p = argparse.ArgumentParser(description=__doc__)
    g = p.add_mutually_exclusive_group(required=True)
    g.add_argument("--series", nargs="+")
    g.add_argument("--merge", nargs="+", type=Path)
    p.add_argument("--preset", choices=STARTERS, default="mist")
    p.add_argument("--out", type=Path, required=True)
    a = p.parse_args()
    save(a.out, merge(a.merge) if a.merge else init(a.series, a.preset))
    print(Design(a.out).sha256)


if __name__ == "__main__":
    main()
