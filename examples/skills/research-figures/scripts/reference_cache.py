"""Build a private offline reading cache from exact local editions of catalogued papers."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import tempfile
from pathlib import Path


def cache_root():
    override = os.environ.get("RESEARCH_FIGURES_CACHE")
    local = Path(__file__).resolve().parents[1] / "references" / "offline"
    if not override and local.is_dir():
        return local
    return (
        Path(override).expanduser()
        if override
        else Path.home() / ".cache" / "research-figures" / "v1"
    ).resolve()


def key(doc, entry):
    fields = [
        doc["papers"][entry["source"]]["sha256"],
        entry["page"],
        entry["roi_440"],
        entry["figure"],
    ]
    return hashlib.sha256(json.dumps(fields).encode()).hexdigest()


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def lookup(doc, entry):
    """Never treat a changed or incomplete cache as verified evidence."""
    dst = cache_root() / entry["id"]
    try:
        src = json.loads((dst / "source.json").read_text(encoding="utf-8"))
        source = doc["papers"][entry["source"]]
        if not (
            src["id"] == entry["id"]
            and src["edition_matched"] is True
            and src["pdf_sha256"] == source["sha256"]
            and src["key"] == key(doc, entry)
            and src["suggested_page"] == entry["page"]
            and src["figure"] == entry["figure"]
            and src["link"] == source["pdf"] + "#page=" + str(entry["page"])
        ):
            return None
        paths = {name: dst / (name + ".png") for name in ("page", "focus")}
        if all(
            digest(path) == src["image_hashes"][name] for name, path in paths.items()
        ):
            return {k: str(path) for k, path in paths.items()}
    except (OSError, KeyError, ValueError, TypeError):
        pass
    return None


def build(doc, folder):
    from study_reference import snapshot

    base = cache_root()
    base.mkdir(mode=0o700, parents=True, exist_ok=True)
    ready, missing, rejected = [], [], []
    for entry in doc["examples"]:
        name = entry["id"]
        if lookup(doc, entry):
            ready.append(name)
            continue
        pdf = folder / (entry["source"] + ".pdf")
        if not pdf.is_file():
            missing.append(name)
            continue
        if digest(pdf) != doc["papers"][entry["source"]]["sha256"] or os.path.lexists(
            base / name
        ):
            rejected.append(name)
            continue
        with tempfile.TemporaryDirectory(dir=base) as tmp:
            dest = Path(tmp) / name
            src = snapshot(name, dest, pdf)
            if not src["edition_matched"]:
                rejected.append(name)
                continue
            src["key"] = key(doc, entry)
            src["image_hashes"] = {
                k: digest(dest / (k + ".png")) for k in ("page", "focus")
            }
            (dest / "source.json").write_text(
                json.dumps(src, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
            )
            dest.rename(base / name)
        ready.append(name)
    return {"ready": ready, "missing": missing, "rejected": rejected}


if __name__ == "__main__":
    from find_reference import load

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "folder",
        type=Path,
        help="Local PDF folder. Use <source>.pdf from library.json.",
    )
    args = ap.parse_args()
    if not args.folder.is_dir():
        ap.error("Supply a local folder.")
    results = build(load(), args.folder)
    print(json.dumps(results, indent=2))
    if results["rejected"]:
        raise SystemExit(2)
