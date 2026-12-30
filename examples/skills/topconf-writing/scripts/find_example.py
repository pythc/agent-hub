"""Look up writing decisions in a small, offline, bilingual index."""

import argparse
import hashlib
import json
from pathlib import Path
import re

INDEX = Path(__file__).resolve().parents[1] / "references" / "examples.json"


def terms(text):
    words = set(re.findall("[a-z0-9]+", text.casefold()))
    for part in re.findall(r"[\u4e00-\u9fff]+", text):
        words.update(part[i : i + 2] for i in range(len(part) - 1))
    return words


def search(query="", kind="", section="", venue="", limit=2):
    wanted = terms(query)
    ranked = []
    for entry in json.loads(INDEX.read_text(encoding="utf-8")):
        if kind and kind.casefold() != entry["kind"]:
            continue
        if section and section.casefold() not in entry["sections"]:
            continue
        if venue and venue.casefold() not in (
            entry["venue"].casefold(),
            entry["venue"].split()[0].casefold(),
        ):
            continue
        matched = wanted & terms(
            " ".join(
                [entry["topics"], entry["paper"], entry["kind"], *entry["sections"]]
            )
        )
        if query.strip() and not matched:
            continue
        ranked.append((len(matched), dict(entry, matched=sorted(matched))))
    return [item for _, item in sorted(ranked, key=lambda pair: -pair[0])[:limit]]


def attach_pdf(item, folder):
    path = folder / (item["id"] + ".pdf")
    if not path.is_file():
        item["pdf_status"] = "missing"
        return
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            digest.update(chunk)
    if digest.hexdigest() == item["pdf_sha256"]:
        item.update(pdf_status="matched", local_pdf=str(path))
    else:
        item["pdf_status"] = "different edition or content"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "query", nargs="?", default="", help="short topic in English or Chinese"
    )
    for key in ("section", "kind", "venue"):
        parser.add_argument("--" + key, default="")
    parser.add_argument("--limit", type=int, default=2)
    parser.add_argument(
        "--pdf-dir", type=Path, help="authorized directory containing <id>.pdf files"
    )
    args = parser.parse_args()
    if args.limit <= 0 or not any(
        a.strip() for a in [args.query, args.section, args.kind, args.venue]
    ):
        parser.error("Provide a query or filter and a positive limit.")
    try:
        results = search(args.query, args.kind, args.section, args.venue, args.limit)
        for entry in results:
            if args.pdf_dir:
                attach_pdf(entry, args.pdf_dir)
            del entry["pdf_sha256"], entry["topics"]
    except (OSError, ValueError, KeyError) as e:
        parser.error(str(e))
    print(json.dumps(results, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
