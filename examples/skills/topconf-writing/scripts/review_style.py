"""Review Markdown and retrieve original form notes about published papers. Offline."""

import argparse
import json
from pathlib import Path
import re
from abstract_signals import signals, body, ABSTRACT
from find_example import INDEX, terms

SECTIONS = (
    "title",
    "abstract",
    "introduction",
    "headings",
    "method",
    "results",
    "discussion",
    "conclusion",
)
CARDS = INDEX.with_name("styles.json")


def analogies(focus="", kind="", venue="", section="", limit=2):
    wanted = terms(focus)
    if not (focus.strip() or venue or kind or section):
        return []
    if section and section not in SECTIONS:
        raise ValueError("Unknown section")
    if limit < 1:
        raise ValueError("Expected a positive limit")
    papers = {p["id"]: p for p in json.loads(INDEX.read_text(encoding="utf-8"))}
    ranked = []
    for c in json.loads(CARDS.read_text(encoding="utf-8")):
        p = papers[c["id"]]
        if kind and p["kind"] != kind.casefold():
            continue
        if venue and venue.casefold() not in [
            p["venue"].casefold(),
            p["venue"].split()[0].casefold(),
        ]:
            continue
        match = wanted & terms(
            " ".join((c["topics"], p["paper"], p["topics"], p["kind"]))
        )
        if focus.strip() and not match:
            continue
        url = p["url"].split("#")[0]
        page = 1 if section in {"title", "abstract", "introduction"} else p["page"]
        record = dict(
            id=c["id"],
            paper=p["paper"],
            venue=p["venue"],
            kind=p["kind"],
            source=url + ("#page=" + str(page) if url.endswith(".pdf") else ""),
            technical_locator=c["locator"],
            matched=sorted(match),
            notes={k: c[k] for k in SECTIONS if not section or k == section},
            limit=p["limit"],
        )
        ranked.append((len(match), record))
    return [r for _, r in sorted(ranked, key=lambda pair: -pair[0])[:limit]]


QUESTION_TITLE = re.compile(
    r"^(?:(?:how|why|what|which|who|where|whether|does|did|do|can|could|should|will|would|is|are|was|were)\b"
    r"|when\s+(?:do|did|does|is|are|can|will)\b|为何|为什么|如何|何时|能否|是否|怎样|多大程度)",
    re.I,
)
CITATIONS = re.compile(
    r"^(?:references|bibliography|sources?|source attribution|参考文献|来源|文献来源)\b",
    re.I,
)


def question_candidates(text):
    """Advisory line locations in authored Markdown. No changes to the manuscript."""
    found = []
    section = "body"
    in_sources = 0
    fence = None
    for line_no, line in enumerate(text.splitlines(), 1):
        s = line.strip()
        if fence:
            if s.startswith(fence) and not s.strip(fence[0]):
                fence = None
            continue
        marker = re.match(r"\x60{3,}|~{3,}", s)
        if marker:
            fence = marker.group()
            continue
        if s.startswith(">"):
            continue
        h = re.match(r"^(#{1,6})\s+(.+)", s)
        if h:
            level = len(h[1])
            if level <= in_sources:
                in_sources = 0
            s = re.sub(r"^\d+(?:\.\d+)*\.?\s+", "", h[2]).strip("*_ ")
            if CITATIONS.match(s) and not in_sources and level > 1:
                in_sources = level
            section = "abstract" if ABSTRACT.match(line) else "body"
        if in_sources:
            continue
        visible = re.sub(
            r"\x60[^\x60]*\x60|(?:https?://|www\.)\S+|\]\([^)]*\)", " ", s, flags=re.I
        )
        reason = "question_mark" if re.search(r"[?？]", visible) else None
        if not reason and h and QUESTION_TITLE.match(visible):
            reason = "check_heading"
        if reason:
            where = ("title" if level == 1 else "heading") if h else section
            found.append({"line": line_no, "where": where, "reason": reason})
    return found


def inspect(text):
    clean = re.sub(r"(?ms)^[ \t]*(\x60{3}|~~~)[^\n]*\n.*?^[ \t]*\1[ \t]*$", "", text)
    headings = re.findall(r"(?m)^[ \t]*(#{1,6})[ \t]+([^\n]+)", clean)
    title = headings[0][1].strip() if headings and headings[0][0] == "#" else None
    abstract = body(clean) if ABSTRACT.search(clean) else None
    return dict(
        title=title,
        question_candidates=question_candidates(text),
        headings=[name.strip() for _, name in headings[int(title is not None) :]],
        abstract=signals(abstract) if abstract else None,
    )


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("paper", type=Path, nargs="?")
    p.add_argument("--focus", default="")
    p.add_argument("--section", choices=SECTIONS, default="")
    p.add_argument("--kind", default="")
    p.add_argument("--venue", default="")
    p.add_argument("--limit", type=int, default=2)
    a = p.parse_args()
    if not any([a.paper, a.focus.strip(), a.kind, a.venue, a.section]):
        p.error("Provide a manuscript or a lookup")
    try:
        out = {"analogies": analogies(a.focus, a.kind, a.venue, a.section, a.limit)}
        if a.paper:
            out["draft"] = inspect(a.paper.read_text(encoding="utf-8-sig"))
        out["use"] = (
            "Read notes as options. State the issue directly. Check flagged lines in context. Preserve exact quotations and source titles. Check scope, decisive evidence and exceptions."
        )
    except (OSError, ValueError, KeyError) as e:
        p.error(str(e))
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
