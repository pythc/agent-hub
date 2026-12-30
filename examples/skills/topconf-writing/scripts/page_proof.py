"""Create a page-level proof from an already compiled manuscript, never its source."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import subprocess
import unicodedata
from collections import Counter
from pathlib import Path

CAPTION = re.compile(
    r"^\s*(?:fig(?:ure)?\.?|图)\s*([A-Z]?\d+(?:\.\d+)*)\b", re.IGNORECASE
)


def norm(t):
    return " ".join(unicodedata.normalize("NFKC", t).casefold().split())


def page_info(page, expect):
    chars = [c for c in page.chars if c["text"].strip()]
    sizes = Counter(round(c["size"], 1) for c in chars if c.get("upright", True))
    fonts = Counter(c["fontname"].split("+")[-1] for c in chars)
    raw = page.extract_text() or ""
    lines = raw.splitlines()
    normalized = norm(raw)
    captions = [l.strip()[:150] for l in lines if CAPTION.match(l)]
    notes = []
    if not chars:
        notes.append("No text layer. Inspect the rendered page.")
    if not captions:
        notes.append(
            "No figure prefix found at line starts. Inspect the caption visually."
        )
    if "??" in raw or "\ufffd" in raw:
        notes.append("Possible unresolved reference or substituted character.")
    return {
        "page": page.page_number,
        "size_pt": [float(page.width), float(page.height)],
        "text_layer": bool(chars),
        "common_sizes_pt": sizes.most_common(6),
        "fonts": fonts.most_common(10),
        "possible_captions": captions[:16],
        "matched": [
            s
            for s in expect
            if re.search(
                r"(?<![a-z0-9])" + re.escape(norm(s)) + r"(?![a-z0-9])", normalized
            )
        ],
        "notes": notes,
    }


def render(pdf, page, dpi, output):
    if shutil.which("pdftoppm"):
        subprocess.run(
            [
                "pdftoppm",
                "-png",
                "-singlefile",
                "-cropbox",
                "-r",
                str(dpi),
                "-f",
                str(page),
                "-l",
                str(page),
                str(pdf),
                str(output.with_suffix("")),
            ],
            check=True,
            timeout=120,
        )
        return "pdftoppm"
    import pypdfium2 as pdfium

    with pdfium.PdfDocument(pdf) as doc:
        doc[page - 1].render(scale=dpi / 72).to_pil().save(output)
    return "pypdfium2"


def proof(pdf, out, pages, expect=(), dpi=144):
    import pdfplumber
    from PIL import Image

    pdf = Path(pdf).resolve(strict=True)
    out = Path(out).absolute()
    if not 72 <= dpi <= 300 or any(not norm(s) for s in expect):
        raise ValueError("Use 72–300 dpi and nonempty search phrases")
    before = hashlib.sha256(pdf.read_bytes()).hexdigest()
    with pdfplumber.open(pdf) as document:
        total = len(document.pages)
        numbers = list(dict.fromkeys(pages)) if pages else list(range(1, total + 1))
        if not numbers or any(n < 1 or n > total for n in numbers):
            raise ValueError(f"Use physical page numbers from 1 to {total}")
        out.mkdir(parents=True, exist_ok=False)
        reports = []
        for n in numbers:
            page = document.pages[n - 1]
            if float(page.width) * float(page.height) * (dpi / 72) ** 2 > 50_000_000:
                raise ValueError(
                    "Page too large for this dpi. Lower the proof resolution."
                )
            info = page_info(page, expect)
            png = out / f"page-{n:03}.png"
            info["engine"] = render(pdf, n, dpi, png)
            gray = out / f"gray-{n:03}.png"
            with Image.open(png) as im:
                im.convert("L").save(gray)
                info["pixels"] = list(im.size)
            info["preview"] = [png.name, gray.name]
            reports.append(info)
            if hasattr(page, "close"):
                page.close()
    if hashlib.sha256(pdf.read_bytes()).hexdigest() != before:
        raise ValueError("Source PDF changed during proofing. Re-run on a stable copy.")
    missing = [s for s in expect if not any(s in r["matched"] for r in reports)]
    summary = {
        "pdf_sha256": before,
        "page_count": total,
        "inspected_pages": reports,
        "dpi": dpi,
        "not_found_in_text": missing,
        "status": "needs visual review",
        "scope": "Text search on selected pages only. Check captions, figure versions, "
        "scale, wrapping and reading order in the actual full-page previews.",
    }
    (out / "pages.json").write_text(
        json.dumps(summary, ensure_ascii=False, indent=2, allow_nan=False) + "\n",
        encoding="utf-8",
    )
    return summary


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("pdf", type=Path)
    p.add_argument("--out", type=Path, required=True)
    p.add_argument(
        "--page",
        type=int,
        action="append",
        help="Repeat for multiple pages. Default all.",
    )
    p.add_argument(
        "--expect",
        action="append",
        default=[],
        help="Literal text to locate, repeatable.",
    )
    p.add_argument("--dpi", type=int, default=144)
    a = p.parse_args()
    report = proof(a.pdf, a.out, a.page, a.expect, a.dpi)
    print(
        json.dumps(
            {
                "report": str(a.out / "pages.json"),
                "pages": len(report["inspected_pages"]),
                "missing": report["not_found_in_text"],
                "status": report["status"],
            },
            ensure_ascii=False,
        )
    )
