"""Report lexical changes in a pair of UTF-8 text/TeX files. No network, writes or LaTeX execution."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re

# A diagnostic, deliberately not a LaTeX parser. Skip simple TeX comments and
# keep citation/reference keys separate from measurements such as -3.5e-2%.
COMMENT = re.compile(r"(?<!\\)(?:\\\\)*%.*$", re.M)
KEYS = re.compile(
    r"\\(?P<cmd>cite(?:al[pt]|author|yearpar|year|[tp])?|textcite|parencite|autocite|nocite|"
    r"(?:auto|eq|name|page|c)?ref|label)\*?\s*(?:\[[^\]]*\]\s*){0,2}\{(?P<keys>[^{}]+)\}",
    re.I,
)
NUMBER = re.compile(
    r"(?<![A-Za-z0-9_])(?:[-+−])?(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?(?:[eE][-+]?\d+)?(?:[ \t]*\\?%)?"
    r"|(?<![\d.])[-+−]?\.\d+(?:[eE][-+]?\d+)?(?:[ \t]*\\?%)?"
)


def extract(path):
    text = path.read_text(encoding="utf-8-sig")
    if path.suffix.lower() in {".tex", ".ltx"}:
        text = COMMENT.sub("", text)
    items = {key: Counter() for key in ("citations", "labels", "references", "numbers")}

    def collect(match):
        cmd = match["cmd"].lower()
        kind = "citations" if "cite" in cmd else ("labels" if cmd == "label" else "references")
        items[kind].update(k.strip() for k in match["keys"].split(",") if k.strip())
        return " "

    text = KEYS.sub(collect, text)
    for token in NUMBER.findall(text):
        token = re.sub(r"[ \t,]", "", token).replace("−", "-").replace(r"\%", "%")
        items["numbers"][token] += 1
    return items


def compare(old, new):
    a, b = extract(old), extract(new)
    return {key: {"removed": a[key] - b[key], "added": b[key] - a[key]} for key in a if a[key] != b[key]}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("original", type=Path)
    parser.add_argument("revised", type=Path)
    args = parser.parse_args()
    try:
        diff = compare(args.original, args.revised)
    except (OSError, UnicodeError) as exc:
        parser.error(str(exc))
    print(json.dumps({"changes": diff, "scope": "Token counts only. Check wording, attribution and row alignment separately."},
                     indent=2, ensure_ascii=False, sort_keys=True))


if __name__ == "__main__":
    main()
