"""Compare exported designs without filenames. Inspect glance.png and detail.png before revealing the key."""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import preferences
from figure_tools import proof
from matplotlib import font_manager
from PIL import Image, ImageDraw, ImageFont
from visual_review import at_width


def read(p):
    return json.loads(p.read_text(encoding="utf-8"))


def dump(p, item):
    with p.open("x", encoding="utf-8") as f:
        json.dump(item, f, indent=2, ensure_ascii=False, allow_nan=False)
        f.write("\n")


def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()


def inspect(path):
    pdf = path / "figure.pdf"
    review = read(path / "review.json")
    sha = digest(pdf)
    if review.get("pdf_sha256") != sha:
        raise ValueError(f"PDF does not match its review in {path}. Re-export both.")
    meta = path / "figure.export.json"
    prov = read(meta).get("provenance", {}) if meta.is_file() else {}
    original = float(review["placement_mm"])
    if not math.isfinite(original) or original <= 0:
        raise ValueError("Missing original placement width")
    sources = {
        v.lower()
        for key in ("sha256", "source_sha256")
        if isinstance((v := prov.get(key)), str) and re.fullmatch(r"[a-fA-F0-9]{64}", v)
    }
    if len(sources) > 1:
        raise ValueError("Conflicting source identifiers in export manifest")
    known = next(iter(sources), None)
    return {
        "path": str(path.absolute()),
        "pdf": sha,
        "review": digest(path / "review.json"),
        "manifest": digest(meta) if meta.exists() else None,
        "source": known,
        "placement": original,
    }, review


def sheet(path, pairs, heading):
    # Contact sheet only. Each thumbnail is an unscaled render of the actual PDF.
    def font(pt):
        return ImageFont.truetype(font_manager.findfont("DejaVu Sans"), pt)

    with Image.open(pairs[0][1]) as im:
        col = im.width
    gap = 24
    heights = []
    for _, src in pairs:
        with Image.open(src) as im:
            heights.append(im.height)
    row = max(heights)
    w = gap + (col + gap) * len(pairs)
    if w * (row + 84) > 45_000_000:
        raise ValueError("Unusually tall figure. Compare separate proofs.")
    canvas = Image.new("RGB", (w, row + 84), "white")
    pen = ImageDraw.Draw(canvas)
    for i, (code, src) in enumerate(pairs):
        x = gap + i * (col + gap)
        pen.text((x, 14), code, fill="#173c41", font=font(18))
        pen.text((x + 32, 18), heading, fill="#546669", font=font(12))
        pen.line((x, 44, x + col - 1, 44), fill="#d3dddb")
        with Image.open(src) as im:
            canvas.paste(im.convert("RGB"), (x, 60 + (row - im.height) // 2))
    canvas.save(path)


def prepare(folders, out, width=None, *, question=None):
    if os.path.lexists(out):
        raise FileExistsError("Use a new --out directory for each comparison.")
    if not 2 <= len(folders) <= 3 or len({p.resolve() for p in folders}) != len(
        folders
    ):
        raise ValueError("Supply two or three distinct publish directories.")
    items = [inspect(p) for p in folders]
    widths = [d["placement"] for d, _ in items]
    if width is None:
        if max(widths) - min(widths) > 0.1:
            raise ValueError(
                "Widths differ. Use --width-mm to choose the intended placement."
            )
        width = min(widths)
    if not math.isfinite(width) or not 20 <= width <= 240:
        raise ValueError("Choose a width between 20 and 240 mm.")
    sources = {d["source"] for d, _ in items if d["source"]}
    if len(sources) > 1:
        raise ValueError(
            "Source hashes differ. Reconcile the inputs before voting. For independent examples use compare.py --independent."
        )
    status = (
        "same input bytes"
        if all(d["source"] for d, _ in items)
        else "input identity unverified"
    )
    out.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as temp:
        temp = Path(temp)
        renders = {}
        for i, (entry, review) in enumerate(items):
            folder = Path(entry["path"])
            trial = temp / f"stage-{i}"
            for which, dpi in [("detail", 144), ("glance", 76)]:
                r = proof(folder / "figure.pdf", trial / which, width, dpi)
                if r["status"] != "rendered":
                    raise ValueError("Install pdftoppm or inspect the PDFs manually.")
            # Sort on both visible rasters, independent of file names, timestamps or input order.
            h = hashlib.sha256()
            for which in ["detail", "glance"]:
                with Image.open(trial / which / "proof.png") as im:
                    h.update(str(im.size).encode("ascii"))
                    h.update(im.tobytes())
            if h.digest() in renders:
                raise ValueError(
                    "Two designs have identical rendered proofs. Keep one or vary the composition."
                )
            renders[h.digest()] = (trial, entry, review)
        key = {}
        summary = {}
        for code, sortkey in zip("KMR", sorted(renders)):
            stage, entry, r = renders[sortkey]
            key[code] = entry
            here = temp / code
            stage.rename(here)
            factor = width / entry["placement"]
            pt = r.get("min_effective_pt")
            floor = r.get("review_threshold_pt", 6.5)
            effective = round(pt * factor, 2) if pt is not None else None
            checks = list(r.get("findings", []))
            if effective is not None and effective < floor - 0.01 and factor < 1:
                checks.append(
                    f"Check type at this placement: {effective:g} pt below {floor:g} pt."
                )
            summary[code] = {
                "height_mm": round(width * r["canvas_mm"][1] / r["canvas_mm"][0], 2),
                "smallest_pt": effective,
                "checks": checks,
                "inspect": r.get("annotation_review", []),
                "marker_warnings": r.get("marker_warnings", []),
                "blocking": bool(
                    r.get("label_mark_conflicts")
                    or r.get("outside_layers")
                    or r.get("line_marker_mismatches")
                    or r.get("rounding_review")
                    or any(
                        pt.get("outside", 0) > 0 for pt in r.get("point_coverage", [])
                    )
                ),
                "visual": at_width(r.get("visual_review"), factor),
            }
        # Keep code fixed but reverse side on the second reading.
        sheet(
            temp / "glance.png",
            [(k, temp / k / "glance/gray.png") for k in key],
            "GRAY",
        )
        sheet(
            temp / "detail.png",
            [(k, temp / k / "detail/proof.png") for k in reversed(key)],
            "COLOR",
        )
        for k in key:
            shutil.rmtree(temp / k / "glance")
        dump(
            temp / "review.json",
            {
                "tasks": preferences.tasks(question),
                "placement_mm": width,
                "source_check": status,
                "reminder": "Inspect the actual evidence before looking at these cues. Fewer labels or lower text area do not determine the winner.",
                "candidates": summary,
            },
        )
        if any(inspect(Path(info["path"]))[0] != info for info in key.values()):
            raise ValueError(
                "Candidate changed during rendering. Regenerate the sheet."
            )
        dump(temp / "key.json", key)
        dump(
            temp / "proofs.json",
            {
                name: digest(temp / name)
                for name in ("glance.png", "detail.png", "review.json", "key.json")
            },
        )
        if os.path.lexists(out):
            raise FileExistsError(str(out))
        temp.rename(out)
    print(
        f"Open {out / 'glance.png'} then {out / 'detail.png'}. Same codes, reversed positions. {width:g} mm. {status}."
    )
    print(
        "先遮住图注看第一眼主次，再定位主判断和反例。比较对齐、标注距离与灰度。按代号复查，不按字数打分。"
    )
    for code, r in summary.items():
        messages = (
            r["checks"]
            + r["inspect"]
            + r["marker_warnings"]
            + r["visual"].get("inspect", [])
        )
        print(
            code,
            f"height {r['height_mm']} mm, min {r['smallest_pt']} pt",
            str(messages[:4])[:530] if messages else "No flags. Read the figure.",
        )
    print(
        "先看两张图。单独调用 judge.py --out 同一目录 --advice。等返回后再决定，下一次调用带上返回的 --review 值。"
    )
    return summary


def checked(out):
    if read(out / "proofs.json") != {
        name: digest(out / name)
        for name in ("glance.png", "detail.png", "review.json", "key.json")
    }:
        raise ValueError("Sheet or key changed. Regenerate before choosing.")
    keys = read(out / "key.json")
    summary = read(out / "review.json")
    if os.path.lexists(out / "choice.json"):
        raise FileExistsError(
            "Preference already recorded. Use a fresh sheet for a revision."
        )
    for info in keys.values():
        current, _ = inspect(Path(info["path"]))
        if current != info:
            raise ValueError("A candidate changed. Make new proofs and compare again.")
    return keys, summary


def review_sheet(keys, summary, out):
    """Bind the returned advice to this sheet and its actual visual evidence."""
    advice = preferences.advice(summary, keys)
    if (
        advice.get("recommendation")
        or advice.get("directions")
        or advice.get("evidence")
    ):
        code = preferences.signature([digest(out / "proofs.json"), advice])[:12]
        return {
            **advice,
            "review": code,
            "next": f"下一次单独调用时加 --review {code}。--pick 选图中代号或 REVISE。说明主判断、例外与代价。",
        }
    return advice


def consult(out):
    keys, summary = checked(out)
    return review_sheet(keys, summary, out)


def choose(out, pick, why, *, review=None):
    if not why or not why.strip():
        raise ValueError("Give a specific visual reason with --why.")
    keys, summary = checked(out)
    suggestion = review_sheet(keys, summary, out)
    if pick != "REVISE" and review != suggestion.get("review"):
        raise ValueError(
            "先单独运行 --advice，等看到本轮建议后再带 --review 返回值选稿。建议或图稿变化后请重新读取。"
        )
    if pick == "PERSONAL":
        pick = suggestion["recommendation"]
        if not pick:
            raise ValueError(
                suggestion["reason"] + "。请根据图面重新判断或使用 REVISE。"
            )
    if pick not in [*keys, "REVISE"]:
        raise ValueError("Pick a displayed code, PERSONAL or REVISE.")
    chosen = keys.get(pick)
    picked = summary["candidates"].get(pick, {})
    flags = list(picked.get("checks", [])) + list(picked.get("marker_warnings", []))
    if picked.get("blocking"):
        flags.append("核对标注、图层、坐标覆盖和统计量后重新检查。")
    recommendation = suggestion.get("recommendation")
    decision = {
        "pick": pick,
        "personal": suggestion
        if chosen
        else {"recommendation": None, "reason": "先修订"},
        "why": why.strip(),
        "source_check": summary["source_check"],
        "pdf_sha256": chosen["pdf"] if chosen else None,
        "check_before_use": flags,
        "status": "revise" if not chosen or flags else "selected_for_verification",
        "basis": "revise"
        if not chosen
        else "visual"
        if not recommendation
        else "matches_preference"
        if recommendation == pick
        else "overrides_preference",
        "reviewed": bool(chosen and review),
        "scope": "A visual preference only. Verify the source, data and final revision separately.",
    }
    dump(out / "choice.json", decision)
    print("Preference:", pick, chosen["path"] if chosen else "revise and compare anew")
    if decision["check_before_use"]:
        print("Resolve or explain before delivery:", decision["check_before_use"])
    print(decision["source_check"], decision["scope"])
    return decision


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("folders", nargs="*", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--width-mm", type=float)
    ap.add_argument("--pick", type=str.upper)
    ap.add_argument(
        "--review",
        help="Review value returned after inspecting this sheet with --advice",
    )
    ap.add_argument("--why")
    ap.add_argument(
        "--question", help="Neutral reading task for context-specific preferences"
    )
    ap.add_argument(
        "--advice",
        action="store_true",
        help="After reading proofs, consult the local profile without revealing file names",
    )
    a = ap.parse_args()
    try:
        if a.review is not None and not a.pick:
            ap.error("--review requires --pick")
        if a.advice:
            if a.pick or a.folders or a.why or a.question or a.width_mm is not None:
                ap.error("--advice only accepts --out")
            print(json.dumps(consult(a.out), ensure_ascii=False, indent=2))
        elif a.pick:
            if a.folders or a.width_mm is not None or a.question is not None:
                ap.error(
                    "When choosing, pass --out, --pick, --why and the applicable --review."
                )
            choose(a.out, a.pick, a.why, review=a.review)
        else:
            if a.why is not None:
                ap.error("--why needs --pick")
            prepare(a.folders, a.out, a.width_mm, question=a.question)
    except (ValueError, OSError, KeyError, subprocess.SubprocessError) as ex:
        ap.error(str(ex))


if __name__ == "__main__":
    main()
