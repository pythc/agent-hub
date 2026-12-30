"""Show a manuscript's section lengths and prose boundaries. Reads UTF-8 files in the supplied order."""
import argparse
import json
from pathlib import Path
import re

MD = re.compile(r"^ {0,3}(#{1,6})[ \t]+(.+?)\s*$")
TEX = re.compile(r"^\s*\\((?:sub){0,2}section|chapter|title)\*?(?:\[[^\]]*\])?\{(.+)\}\s*$")
ABSTRACT = re.compile(r"^\s*\\begin\{abstract\}\s*$")
FENCE = re.compile(r"^ {0,3}(`{3,}|~{3,})")
CJK = re.compile(r"[\u4e00-\u9fff]")


def count(text, unit):
    return len(CJK.findall(text)) if unit == "han" else len(text.split())


def inspect(files, unit="words", maximum=None):
    sections = []
    total = 0
    for path in files:
        text = path.read_text(encoding="utf-8-sig")
        total += count(text, unit)
        title, first, lines, fence = "(opening)", 1, [], None
        visible = []

        def emit():
            if not any(line.strip() for line in lines):
                return
            parts = [" ".join(x.split()) for x in re.split(r"\n\s*\n", "\n".join(visible)) if x.strip()]
            sections.append(dict(file=str(path), line=first, heading=title, units=count("\n".join(lines), unit),
                                 opening=parts[0][:320] if parts else "", ending=parts[-1][-320:] if parts else ""))

        for line_number, line in enumerate(text.splitlines(), 1):
            mark = FENCE.match(line)
            if fence:
                lines.append(line)
                if line.strip().startswith(fence) and set(line.strip()) == {fence[0]}:
                    fence = None
                    visible.append("")
                continue
            if mark:
                fence = mark[1]
                lines.append(line)
                visible.append("")
                continue
            found = MD.match(line) or TEX.match(line)
            if found or ABSTRACT.match(line):
                emit()
                title = found[2] if found else "Abstract"
                first, lines, visible = line_number, [line], []
            else:
                lines.append(line)
                visible.append("" if line.strip() == r"\end{abstract}" else line)
        emit()
    return dict(unit=unit, total=total, limit=maximum,
                excess=None if maximum is None else max(0, total - maximum), sections=sections,
                note="Counts include headings and raw markup. Extracts are truncated to 320 characters. Check meaning and venue rules separately.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--unit", choices=["han", "words"], default="words",
                        help="Count U+4E00 to U+9FFF characters or whitespace-separated tokens.")
    parser.add_argument("--limit", type=int)
    parser.add_argument("files", type=Path, nargs="+")
    opts = parser.parse_args()
    if opts.limit is not None and opts.limit <= 0:
        parser.error("The length limit must be positive.")
    try:
        report = inspect(opts.files, opts.unit, opts.limit)
    except (OSError, UnicodeError) as exc:
        parser.error(str(exc))
    print(json.dumps(report, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
