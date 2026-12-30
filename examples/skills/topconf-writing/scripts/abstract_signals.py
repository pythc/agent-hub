"""Inspect numerical expressions in a supplied abstract. No network, scores or style enforcement."""

import argparse
import json
from pathlib import Path
import re
import sys
import unicodedata

# Remove links, citations and common alphanumeric identifiers before counting.
LINK = re.compile(
    r"(?:https?://|www\.)\S+|\\(?:cite\w*|ref)\{[^{}]*\}|\[\d+(?:\s*[-,–]\s*\d+)*\]",
    re.I,
)
IDENTIFIER = re.compile(r"\b[a-zA-Z][a-zA-Z\d._]*[-‐‑]\d+(?:\.\d+)*(?:[A-Za-z]+)?\b")
VALUE = re.compile(
    r"(?<![A-Za-z0-9_])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][+\-]?\d+)?"
    r"(?:(?:\s*)(?P<unit>%|×|[xX](?![a-zA-Z])|percent(?:age points?)?\b|times\b|倍|个百分点|[kKmMbBtT]\b|ms\b|[GM]B\b))?"
    r"(?![A-Za-z0-9_]|\.\d)",
    re.I,
)
ABSTRACT = re.compile(
    r"(?im)^[ \t]*#{1,6}[ \t]+(?:\d+\.?[ \t]+)?(?:abstract|摘要)[ \t]*$"
)


def body(text):
    """Accept just the abstract, or a Markdown manuscript with an Abstract heading."""
    match = ABSTRACT.search(text)
    if match:
        return re.split(r"(?m)^[ \t]*#{1,6}[ \t]+", text[match.end() :], maxsplit=1)[
            0
        ].strip()
    if re.search(r"(?m)^\s*#{1,6}\s", text):
        raise ValueError(
            "Pass the abstract alone or use a Markdown Abstract or 摘要 heading."
        )
    return text.strip()


def signals(text):
    plain = unicodedata.normalize("NFKC", text)
    plain = LINK.sub(" ", plain)
    plain = plain.replace(r"\%", "%").replace(r"\times", "×").replace("$", "")
    plain = IDENTIFIER.sub(" ", plain)
    values = []
    rates = []
    for match in VALUE.finditer(plain):
        value = match.group()
        unit = (match.group("unit") or "").lower()
        if not unit and re.fullmatch(r"(?:19|20)\d{2}", value):
            continue
        values.append(value)
        if unit in {
            "%",
            "×",
            "x",
            "percent",
            "percentage points",
            "times",
            "倍",
            "个百分点",
        }:
            rates.append(value)
    return {
        "numeric_mentions": len(values),
        "values": values,
        "rate_or_factor_mentions": len(rates),
        "rates_or_factors": rates,
    }


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("file", help="UTF-8 text, Markdown or - for stdin")
    opt = p.parse_args()
    try:
        text = body(
            sys.stdin.read()
            if opt.file == "-"
            else Path(opt.file).read_text(encoding="utf-8-sig")
        )
        if not text:
            raise ValueError("Empty abstract")
    except (OSError, ValueError) as exc:
        p.error(str(exc))
    print(json.dumps(signals(text), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
