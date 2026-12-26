"""Inspect a numbered paper figure privately. Reads a local PDF unless --fetch is explicit."""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import urlparse

from find_reference import load
from reference_cache import lookup

MAX_BYTES = 48 * 1024 * 1024


def read_public_pdf(url):
    # Only a URL from the bundled catalog is requested. No query text or local data.
    request = urllib.request.Request(url, headers={"Accept": "application/pdf"})
    with urllib.request.urlopen(request, timeout=25) as response:
        if urlparse(response.geturl()).scheme != "https":
            raise ValueError("Expected an HTTPS PDF.")
        data = response.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise ValueError("Reference exceeds 48 MiB. Use a local copy with --pdf.")
    return data


def snapshot(entry_id, folder, pdf=None, fetch=False):
    doc = load()
    item = next((e for e in doc["examples"] if e["id"] == entry_id), None)
    if not item:
        raise ValueError("Unknown reference ID. See find_reference.py --list.")
    if pdf is not None and fetch:
        raise ValueError("Choose a local PDF or explicit fetch.")
    if os.path.lexists(folder):
        raise FileExistsError(f"Use a new inspection directory: {folder}")
    if pdf is None and (not fetch or lookup(doc, item)):
        found = lookup(doc, item)
        if not found:
            raise ValueError(
                "No verified offline entry. Supply a PDF with --pdf or explicitly request --fetch."
            )
        source = Path(found["focus"]).parent
        shutil.copytree(
            source,
            folder,
            ignore=lambda p, files: (
                set(files) - {"source.json", "page.png", "focus.png"}
            ),
        )
        return json.loads((Path(folder) / "source.json").read_text(encoding="utf-8"))
    if not shutil.which("pdftoppm"):
        raise OSError(
            "Need pdftoppm for inspection. Alternatively, open the listed page in a PDF viewer."
        )
    paper = doc["papers"][item["source"]]
    data = read_public_pdf(paper["pdf"]) if fetch else Path(pdf).read_bytes()
    if not data.startswith(b"%PDF-"):
        raise ValueError(
            "Expected a PDF. Check the source or open the article manually."
        )
    digest = hashlib.sha256(data).hexdigest()
    match = digest == paper["sha256"]
    page = str(item["page"])
    result = {
        "id": entry_id,
        "title": paper["title"],
        "figure": item["figure"],
        "link": paper["pdf"] + "#page=" + page,
        "pdf_sha256": digest,
        "edition_matched": match,
        "suggested_page": int(page),
        "observation_in_index": item["observe"],
        "adapt": item["adapt"],
        "status": "Inspect page.png and focus.png visually and confirm the caption."
        if match
        else "Different PDF. Confirm page, caption and source manually. No automatic crop.",
    }
    folder = Path(folder)
    folder.mkdir(exist_ok=False, parents=True)

    def page_render(target, scale, extra):
        cmd = [
            "pdftoppm",
            "-singlefile",
            "-png",
            "-f",
            page,
            "-l",
            page,
            "-scale-to",
            str(scale),
            *extra,
            "-",
            str(folder / target),
        ]
        subprocess.run(cmd, input=data, check=True, timeout=45)
        if not (folder / (target + ".png")).is_file():
            raise OSError("No page rendered. Check publication version and page count.")

    page_render("page", 1320, [])
    if match:
        x0, y0, x1, y1 = item["roi_440"]
        # Coordinates are measured on full-page 440 px long-edge proofs, not arbitrary PDFs.
        factor = max(4, min(9, round(1240 / (x1 - x0))))
        page_render(
            "focus",
            440 * factor,
            [
                "-x",
                str(x0 * factor),
                "-y",
                str(y0 * factor),
                "-W",
                str((x1 - x0) * factor),
                "-H",
                str((y1 - y0) * factor),
            ],
        )
    (folder / "source.json").write_text(
        json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    return result


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("id")
    ap.add_argument("--out", type=Path, required=True)
    mode = ap.add_mutually_exclusive_group()
    mode.add_argument("--pdf", type=Path)
    mode.add_argument(
        "--fetch",
        action="store_true",
        help="Allow download of the public catalog PDF on cache miss. No file upload.",
    )
    a = ap.parse_args()
    try:
        result = snapshot(a.id, a.out, a.pdf, a.fetch)
    except (
        OSError,
        ValueError,
        subprocess.SubprocessError,
        urllib.error.URLError,
    ) as exc:
        ap.error(str(exc))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
