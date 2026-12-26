"""A private proof sheet. Compare two or three real exports with the same placement width."""

import argparse
import hashlib
import json
import math
import os
import re
import subprocess
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
from figure_tools import proof, style
from find_reference import load


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def candidate(folder):
    meta = read_json(folder / "figure.export.json")["provenance"]
    review = read_json(folder / "review.json")
    pdf = folder / "figure.pdf"
    digest = hashlib.sha256(pdf.read_bytes()).hexdigest()
    if review.get("pdf_sha256", digest) != digest:
        raise ValueError(
            f"Changed PDF in {folder}. Refresh the export and checks before comparison."
        )
    return {
        "folder": folder.name,
        "pdf_sha256": digest,
        "original_width": review["placement_mm"],
        "source_sha256": meta.get("sha256"),
        "settings": meta.get("settings", {}),
        "transform": meta.get("transform"),
        "findings": review["findings"],
        "marker_warnings": review.get("marker_warnings", []),
        "marker_locations": review.get("marker_locations", []),
        "min_effective_pt": review["min_effective_pt"],
    }


def reference(folder):
    src = read_json(folder / "source.json")
    doc = load()
    item = next((e for e in doc["examples"] if e["id"] == src["id"]), None)
    if not item or doc["papers"][item["source"]]["sha256"] != src["pdf_sha256"]:
        raise ValueError(
            "Reference edition differs. Inspect manually and omit --study for this source."
        )
    name = doc["papers"][item["source"]]["short"]
    return {"id": item["id"], "name": name + "  " + item["figure"], "link": src["link"]}


def board(path, question, plots, refs):
    # Each proof is rasterized at the same DPI and physical width. The reference row is illustrative.
    images = {p: plt.imread(p) for row in plots for p in row}
    for _, img in refs:
        images[img] = plt.imread(img)
    width = images[plots[0][0]].shape[1]
    rh = max(images[pair[0]].shape[0] for pair in plots)
    margin = 26
    w = (len(plots) * width) + (len(plots) + 1) * margin
    tile = max(120, min(325, int(w * 0.24))) if refs else 0
    refh = tile + 73 if refs else 0
    figheight = 100 + refh + 2 * (rh + 46)
    with style(cjk=bool(re.search(r"[\u3400-\u9fff]", question))):
        dpi = 144
        f = plt.figure(figsize=(w / dpi, figheight / dpi), dpi=dpi)

        def text(x, y, txt, fs=8.5, color="#253947"):
            return f.text(
                x / w,
                1 - y / figheight,
                txt,
                fontsize=fs,
                va="top",
                color=color,
                parse_math=False,
            )

        def show(p, x, y, ww, hh):
            a = f.add_axes([x / w, 1 - (y + hh) / figheight, ww / w, hh / figheight])
            a.imshow(
                images[p],
                aspect="equal",
                interpolation="none",
                cmap="gray",
                vmin=0,
                vmax=1,
            )
            a.set_axis_off()

        title = text(margin, 15, question, 10.3)
        f.canvas.draw()
        if title.get_window_extent().width > w - 2 * margin:
            plt.close(f)
            raise ValueError("Use a shorter review question for this sheet.")
        y = 61
        for j, (name, p) in enumerate(refs):
            col = (w - margin) / len(refs)
            left = margin + j * col
            text(left, y, "Reference   /   " + name, color="#4D6371")
            show(p, left, y + 31, col - margin, tile)
        y += refh
        for j, ps in enumerate(plots):
            x = margin + j * (width + margin)
            for row, p in enumerate(ps):
                pos = y + row * (rh + 46)
                text(
                    x,
                    pos,
                    f"{j + 1:02d}    /    "
                    + ("Print proof" if not row else "Grayscale"),
                    color="#4D6371",
                )
                show(p, x, pos + 28, width, images[p].shape[0])
        f.savefig(path, dpi=dpi, bbox_inches=None, facecolor="white")
        plt.close(f)


def compare(folders, question, out, studies=(), width=None, independent=False):
    if not 2 <= len(folders) <= 3 or len({p.resolve() for p in folders}) != len(
        folders
    ):
        raise ValueError("Supply two or three distinct export folders.")
    if len(studies) > 2:
        raise ValueError("Use up to two references on a sheet.")
    if not question.strip() or "\n" in question or "\r" in question:
        raise ValueError("Provide one short review question.")
    if os.path.lexists(out):
        raise ValueError("Use a new output directory.")
    candidates = [candidate(p) for p in folders]
    sources = [reference(p) for p in studies]
    hashes = {c["source_sha256"] for c in candidates}
    same = len(hashes) == 1 and bool(
        re.fullmatch("[a-f0-9]{64}", str(next(iter(hashes))))
    )
    if not same and not independent:
        raise ValueError(
            "Different or missing source hashes. Reconcile source values first. Use --independent only for separate inputs."
        )
    if width is None:
        widths = {c["original_width"] for c in candidates}
        if len(widths) > 1:
            raise ValueError("Different placement widths. Choose a common --width-mm.")
        width = next(iter(widths))
    if not math.isfinite(width) or not 20 <= width <= 240:
        raise ValueError("Choose a comparison width of 20 to 240 mm.")
    out.mkdir(parents=True)
    plots = []
    for i, (path, info) in enumerate(zip(folders, candidates), start=1):
        stem = out / str(i)
        status = proof(path / "figure.pdf", stem, width)
        if status["status"] != "rendered":
            raise ValueError("Need pdftoppm to compare the actual PDFs.")
        if info["min_effective_pt"] is not None:
            info["min_at_comparison_width_pt"] = round(
                info["min_effective_pt"] * width / info["original_width"], 2
            )
        plots.append((stem / "proof.png", stem / "gray.png"))
    refs = [
        (data["name"], folder / "focus.png") for folder, data in zip(studies, sources)
    ]
    board(out / "sheet.png", question, plots, refs)
    settings = [item["settings"] for item in candidates]
    changed = [
        k
        for k in sorted(set().union(*settings))
        if any(s.get(k) != settings[0].get(k) for s in settings)
    ]
    report = {
        "question": question,
        "placement_mm": width,
        "same_input_bytes": same,
        "settings_that_differ": changed,
        "candidates": candidates,
        "sources": sources,
        "review": "Open the sheet. Compare what remains readable, what each design hides, and which detail was adapted. Same bytes do not verify units or transformations. No winner selected.",
        "scope": "Private layout check. Reference images are not at print scale. Keep this sheet out of deliverables.",
    }
    (out / "comparison.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return report


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("folders", nargs="+", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument(
        "--study",
        type=Path,
        action="append",
        default=[],
        help="A study_reference.py output directory, at most twice",
    )
    ap.add_argument("--question", required=True)
    ap.add_argument("--width-mm", type=float)
    ap.add_argument(
        "--independent",
        action="store_true",
        help="Allow different inputs for a visual comparison only",
    )
    a = ap.parse_args()
    try:
        r = compare(a.folders, a.question, a.out, a.study, a.width_mm, a.independent)
    except (KeyError, OSError, ValueError, subprocess.SubprocessError) as e:
        ap.error(str(e))
    print(
        json.dumps(
            {
                "open": str(a.out / "sheet.png"),
                "same_input_bytes": r["same_input_bytes"],
                "check_differences": r["settings_that_differ"],
                "scope": r["scope"],
            },
            ensure_ascii=False,
        )
    )


if __name__ == "__main__":
    main()
