"""Prepare image-only reviewer input, reconcile independent readings and check the final PDF.

No network calls. Give each fresh reader the contents of one send-N directory only.
"""

from __future__ import annotations

import argparse
import contextlib
import io
import json
import os
import secrets
import tempfile
from pathlib import Path

import preferences
from figure_tools import proof
from judge import digest, dump, inspect, prepare, read, sheet

PUBLIC = ("brief.txt", "glance.png", "detail.png")


def public_files(folder):
    if folder.is_symlink() or {f.name for f in folder.iterdir()} != set(PUBLIC):
        raise ValueError(
            "Send only the three prepared files. Unexpected file or missing review input."
        )
    if any((folder / f).is_symlink() or not (folder / f).is_file() for f in PUBLIC):
        raise ValueError("Invalid proof files")
    return {f: digest(folder / f) for f in PUBLIC}


def brief(question, width):
    if not question.strip() or len(question) > 1500:
        raise ValueError("Give a short, neutral reading question.")
    return (
        f"我在为英文论文的正文选图，想让读者看清这个问题。{question.strip()}\n"
        f"两张附件是同一批候选在 {width:g} mm 栏宽下的灰度小样和彩色详图，位置有交换，按字母认图。"
        "请看完两张附件，从第一次读论文的角度说说你会选哪版、为什么，能否直接使用。"
        "如果有需要改的地方，请指出图中具体位置。也可以都不选。简短评图即可。"
    )


def make(folders, out, question, author, repeat=False, width=None):
    author = author.strip()
    if not author:
        raise ValueError("Supply the author session identifier.")
    if os.path.lexists(out):
        raise FileExistsError("Choose a new review directory")
    out.parent.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=out.parent) as t:
        temp = Path(t)
        work = temp / "private"
        with contextlib.redirect_stdout(io.StringIO()):
            prepare(folders, work, width, question=question)
        report = read(work / "review.json")
        width = report["placement_mm"]
        keys = read(work / "key.json")
        order = list(keys)
        secrets.SystemRandom().shuffle(order)
        rounds = []
        for j in range(2 if repeat else 1):
            dest = temp / f"send-{j + 1}"
            dest.mkdir()
            assignment = dict(zip("ABC"[: len(order)], order, strict=True))
            (dest / "brief.txt").write_text(brief(question, width), encoding="utf-8")
            # Rerender only the small grey proof. Compose from PDF pixels, never PDF metadata.
            with tempfile.TemporaryDirectory(dir=work) as scratch:
                small = []
                large = []
                for label, code in assignment.items():
                    here = Path(scratch) / label
                    if (
                        proof(keys[code]["path"] + "/figure.pdf", here, width, 76)[
                            "status"
                        ]
                        != "rendered"
                    ):
                        raise ValueError("Cannot render the requested PDF")
                    small.append((label, here / "gray.png"))
                    large.append((label, work / code / "detail/proof.png"))
                sheet(dest / "glance.png", small, "GRAY")
                sheet(dest / "detail.png", large[::-1], "COLOR")
            rounds.append({"map": assignment, "files": public_files(dest)})
            order = order[1:] + order[:1]
        data = {
            "author": author,
            "readers": rounds,
            "private": {n: digest(work / n) for n in ("key.json", "review.json")},
        }
        dump(work / "state.json", data)
        verify(temp)
        if os.path.lexists(out):
            raise FileExistsError(str(out))
        temp.rename(out)
    return {
        "packets": [f"send-{j + 1}" for j in range(len(rounds))],
        "instruction": "Each fresh session gets one brief and its two PNGs only. Never share the parent directory, private files, writer history or past replies.",
    }


def verify(out):
    work = out / "private"
    data = read(work / "state.json")
    if data["private"] != {n: digest(work / n) for n in ("key.json", "review.json")}:
        raise ValueError("The local key or report changed")
    keys = read(work / "key.json")
    for v in keys.values():
        if inspect(Path(v["path"]))[0] != v:
            raise ValueError("An evaluated draft changed. Prepare new proofs.")
    for j, item in enumerate(data["readers"], 1):
        if item["files"] != public_files(out / f"send-{j}"):
            raise ValueError("Review input changed")
        if sorted(item["map"].values()) != sorted(keys):
            raise ValueError("Invalid blind index")
    return data, keys


def record(out, index, reader, reply, pick, verdict):
    state, _ = verify(out)
    rounds = state["readers"]
    ident = reader.strip()
    text = reply.strip()
    if not ident or not text or not 1 <= index <= len(rounds):
        raise ValueError("Supply reader, complete response and a valid round.")
    if ident == state["author"]:
        raise ValueError("Writer cannot be an independent reader.")
    private = out / "private"
    for f in private.glob("reader-*.json"):
        if read(f)["reader"] == ident:
            raise ValueError("Use a fresh reader for each packet.")
    mapping = rounds[index - 1]["map"]
    if pick not in [*mapping, "NONE", "TIE"] or verdict not in [
        "ready",
        "revise",
        "uncertain",
    ]:
        raise ValueError("Invalid preference or verdict")
    if pick == "NONE" and verdict == "ready":
        raise ValueError("No approved draft identified.")
    entry = {
        "reader": ident,
        "round": index,
        "reply": text,
        "pick": pick,
        "verdict": verdict,
        "packet": rounds[index - 1]["files"],
        "state": digest(private / "state.json"),
    }
    dump(private / f"reader-{index}.json", entry)
    return {"recorded": index, "total": len(rounds)}


def reconcile(out, final=None):
    state, keys = verify(out)
    work = out / "private"
    reviews = []
    for i, item in enumerate(state["readers"], 1):
        path = work / f"reader-{i}.json"
        if not path.exists():
            return {"status": "pending", "missing": i}
        row = read(path)
        if (
            row["state"] != digest(work / "state.json")
            or row["round"] != i
            or row["packet"] != item["files"]
        ):
            raise ValueError("Reply does not match the presented material.")
        if row["reader"] in [state["author"], *(v["reader"] for v in reviews)]:
            raise ValueError("Reader identities must be distinct")
        pick = item["map"].get(row["pick"], row["pick"])
        reviews.append({**row, "candidate": pick, "legend": item["map"]})
    summary = read(work / "review.json")
    picks = {v["candidate"] for v in reviews}
    preferred = next(iter(picks)) if len(picks) == 1 and picks <= set(keys) else None
    flag = (
        "split"
        if len(picks) > 1
        else ("no_choice" if preferred is None else "preferred")
    )
    result = {
        "status": flag,
        "preferred": preferred,
        "readings": reviews,
        "drafts": {
            k: {
                "folder": v["path"],
                "pdf": v["pdf"],
                "findings": summary["candidates"][k]["checks"],
            }
            for k, v in keys.items()
        },
        "source_check": summary["source_check"],
    }
    # Only the local reconciliation process reads taste. Never send it to reviewers.
    result["personal"] = preferences.advice(summary, keys, peer=reviews)
    result["tie_break"] = (
        result["personal"]["recommendation"] if preferred is None else None
    )
    if final is not None:
        actual, report = inspect(final)
        known = {v["source"] for v in keys.values() if v["source"]}
        if actual["source"] and known and actual["source"] not in known:
            raise ValueError("Final figure has a different source.")
        evaluated = next(
            (k for k, v in keys.items() if v["pdf"] == actual["pdf"]), None
        )
        reasons = []
        if evaluated is None:
            reasons.append("Revised PDF has not been read. Compare it again.")
        if not preferred or evaluated != preferred:
            reasons.append("No shared preference for this exact version.")
        if any(v["verdict"] != "ready" for v in reviews):
            reasons.append("Reader requested revision or did not confirm readiness.")
        if abs(actual["placement"] - summary["placement_mm"]) > 0.1:
            reasons.append("Final placement differs from peer proof.")
        checks = list(
            dict.fromkeys(
                [
                    *report.get("findings", []),
                    *report.get("marker_warnings", []),
                    *(
                        ["核实图层、数值、可见性或标注冲突"]
                        if evaluated
                        and summary["candidates"][evaluated].get("blocking")
                        else []
                    ),
                    *(summary["candidates"][evaluated]["checks"] if evaluated else []),
                ]
            )
        )
        if checks:
            reasons.append("Inspect unresolved layout warnings.")
        result["final"] = {
            "sha256": actual["pdf"],
            "reviewed_as": evaluated,
            "visual_status": "hold" if reasons else "supported",
            "reasons": reasons,
            "findings": checks,
            "data_status": "Verify separately against raw data. No statistical or submission approval.",
        }
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    sub = ap.add_subparsers(dest="mode", required=True)
    create = sub.add_parser("prepare")
    create.add_argument("folders", nargs="+", type=Path)
    create.add_argument("--question", required=True)
    create.add_argument("--author", required=True)
    create.add_argument("--repeat", action="store_true")
    create.add_argument("--width-mm", type=float)
    add = sub.add_parser(
        "record", help="Transcribe a response without changing its meaning"
    )
    add.add_argument("--round", type=int, default=1)
    add.add_argument("--reader", required=True)
    add.add_argument("--reply", required=True, type=Path)
    add.add_argument(
        "--pick", required=True, type=str.upper, choices=["A", "B", "C", "NONE", "TIE"]
    )
    add.add_argument(
        "--verdict", required=True, choices=["ready", "revise", "uncertain"]
    )
    result = sub.add_parser("result")
    result.add_argument("--final", type=Path)
    for sp in (create, add, result):
        sp.add_argument("--out", required=True, type=Path)
    a = ap.parse_args()
    try:
        if a.mode == "prepare":
            d = make(a.folders, a.out, a.question, a.author, a.repeat, a.width_mm)
        elif a.mode == "record":
            d = record(
                a.out,
                a.round,
                a.reader,
                a.reply.read_text(encoding="utf-8"),
                a.pick,
                a.verdict,
            )
        else:
            d = reconcile(a.out, a.final)
        print(json.dumps(d, ensure_ascii=False, indent=2))
    except (OSError, ValueError, TypeError, KeyError) as e:
        ap.error(str(e))


if __name__ == "__main__":
    main()
