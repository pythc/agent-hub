"""Read ordered UTF-8 manuscript files and report length and section junctions.
The model writes and edits. This checker never changes a document or calls a service.
"""
import argparse
import json
import sys
from pathlib import Path

from paper_outline import count, inspect as outline


class StandardInput:
    def __init__(self):
        self.text = sys.stdin.read().lstrip("\ufeff")

    def __str__(self):
        return "<stdin>"

    def read_text(self, encoding):
        return self.text


def allowance(total, low, high):
    if (low is not None and low < 0) or (high is not None and high < 1):
        raise ValueError("Bounds must be nonnegative and max must be positive.")
    if low is not None and high is not None and low > high:
        raise ValueError("min exceeds max.")
    missing = max(0, low - total) if low is not None else 0
    excess = max(0, total - high) if high is not None else 0
    status = "unbounded" if low is None and high is None else "within"
    if missing or excess:
        status = "short" if missing else "long"
    if low is not None and high is not None:
        target = (low + high) // 2
    elif missing:
        target = low
    elif excess:
        target = max(1, high * 95 // 100)
    else:
        target = total
    return dict(minimum=low, maximum=high, status=status, minimum_add=missing,
                minimum_cut=excess, suggested_delta=target-total if missing or excess else 0)


def location(section):
    return {k: section[k] for k in ("file", "line", "heading")}


def report(paths, phase, unit, low, high, draft=None):
    if not paths or len({p.resolve() if isinstance(p, Path) else str(p) for p in paths}) != len(paths):
        raise ValueError("Supply each manuscript part exactly once.")
    data = outline(paths, unit)
    total = data["total"]
    if total == 0:
        raise ValueError("No countable text in this unit.")
    sections = data["sections"]
    body = [s for s in sections if s["opening"]]
    pairs = [{"from": location(a), "tail": a["ending"][-220:],
              "to": location(b), "head": b["opening"][:220]}
             for a, b in zip(body, body[1:])]
    limits = allowance(total, low, high)
    answer = dict(phase=phase, unit=unit, total=total, bounds=limits,
                  sections=[dict(location(s), units=s["units"]) for s in sections],
                  junctions=pairs,
                  note="Raw counts include markup. Adjacent prose excerpts omit empty headings and fenced blocks. Check logical dependence and distant references by reading.")
    if draft is not None:
        if phase != "final":
            raise ValueError("--draft is for the final check only.")
        if any(isinstance(p, Path) and p.samefile(draft) for p in paths):
            raise ValueError("Preserve the draft separately.")
        original = draft.read_text(encoding="utf-8-sig")
        before = count(original, unit)
        if not before:
            raise ValueError("Empty draft in this unit.")
        after = "\n".join(p.read_text(encoding="utf-8-sig") for p in paths)
        answer["comparison"] = dict(draft_total=before, delta=total-before,
                                    text_changed=original.strip() != after.strip())
    return answer


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("phase", choices=("draft", "final"))
    parser.add_argument("--min", type=int, dest="low")
    parser.add_argument("--max", type=int, dest="high")
    parser.add_argument("--draft", type=Path)
    parser.add_argument("--unit", choices=("words", "han"), default="words")
    parser.add_argument("files", nargs="+")
    args = parser.parse_args()
    if args.files.count("-") > 1:
        parser.error("Use stdin at most once.")
    try:
        paths = [StandardInput() if f == "-" else Path(f) for f in args.files]
        result = report(paths, args.phase, args.unit, args.low, args.high, args.draft)
    except (OSError, ValueError, RuntimeError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    if args.phase == "final" and result["bounds"]["status"] in ("short", "long"):
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
