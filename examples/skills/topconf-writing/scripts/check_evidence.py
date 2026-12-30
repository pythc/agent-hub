"""Check explicit claim anchors, source excerpts and numeric witnesses. No inference or writes."""

import argparse
import csv
from decimal import Decimal, InvalidOperation
from fractions import Fraction
import hashlib
import io
import json
import operator
from pathlib import Path
import re
import sys

OPS = {
    ">": operator.gt,
    ">=": operator.ge,
    "=": operator.eq,
    "<": operator.lt,
    "<=": operator.le,
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def unique_dict(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"duplicate field {key}")
        result[key] = value
    return result


def label(value):
    return isinstance(value, str) and bool(value.strip())


def location(whole, part):
    require(label(part), "expected a nonempty exact text anchor")
    i = whole.find(part)
    if i < 0:
        return "missing or changed"
    if whole.find(part, i + 1) >= 0:
        return "ambiguous"
    return whole.count("\n", 0, i) + 1


def parse_table(text, key):
    require(label(key), "supply key for the CSV")
    reader = csv.reader(io.StringIO(text, newline=""), strict=True)
    header = next(reader, [])
    require(
        key in header and len(set(header)) == len(header) and all(map(label, header)),
        "missing key or invalid/duplicate CSV columns",
    )
    rows = {}
    for parts in reader:
        if not parts:
            continue
        require(
            len(parts) == len(header),
            f"malformed CSV row ending at line {reader.line_num}",
        )
        row = dict(zip(header, parts))
        name = row[key]
        require(
            label(name) and name == name.strip() and name not in rows,
            f"empty, padded or duplicate key {name!r}",
        )
        rows[name] = row
    require(rows, "empty CSV")
    return rows


def number(raw):
    if not isinstance(raw, str) or not re.fullmatch(
        r"[+\-−]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+\-]?[0-9]+)?", raw.strip()
    ):
        return None
    try:
        n = Decimal(raw.strip().replace("−", "-"))
        return n if n.is_finite() and abs(n.as_tuple().exponent) <= 1000 else None
    except InvalidOperation:
        return None


def literal_check(fact, text, rows):
    """Compare a declared scalar to one table cell or a scaled ratio, without rounding."""
    require(
        isinstance(fact, dict)
        and set(fact) <= {"row", "column", "of", "scale", "literal"}
        and all(label(fact.get(k)) for k in ["row", "column", "literal"])
        and all(label(v) for v in fact.values()),
        "invalid fact binding",
    )
    key, col, literal = fact["row"], fact["column"], fact["literal"]
    divisor = fact.get("of")
    scale = number(fact.get("scale", "1"))
    stated = number(literal)
    require(
        stated is not None
        and scale is not None
        and scale > 0
        and literal.strip() == literal,
        "literal and positive scale must be numeric strings",
    )
    require(
        rows
        and all(name in next(iter(rows.values())) for name in [col, divisor] if name),
        "missing table or fact column",
    )
    result = dict(fact)
    # Avoid reading 5 from 15, −5, .5 or 5.2. Use plain decimal tokens.
    pattern = (
        r"(?<![A-Za-z0-9_.+−\-])(?<!\d,)"
        + re.escape(literal)
        + r"(?!\d|[.,]\d|[eE][+\-]?\d)"
    )
    if len(re.findall(pattern, text)) != 1:
        return dict(result, issue="missing or ambiguous numeric literal")
    if key not in rows:
        return dict(result, issue="missing row")
    raw = rows[key][col]
    base = rows[key][divisor] if divisor else "1"
    result.update(cell=raw, divisor=base)
    a, b = number(raw), number(base)
    if a is None or b is None or b <= 0:
        return dict(
            result, issue="missing, invalid or nonpositive denominator or invalid value"
        )
    if Fraction(a) * Fraction(scale) != Fraction(stated) * Fraction(b):
        result["issue"] = "value differs"
    return result


def witnesses(claim, rows):
    for field in ("candidates", "targets"):
        group = claim.get(field)
        require(
            isinstance(group, list)
            and group
            and all(map(label, group))
            and len(group) == len(set(group)),
            f"expected unique {field}",
        )
    candidates, targets = claim["candidates"], claim["targets"]
    require(
        not set(candidates).intersection(targets), "candidate and target groups overlap"
    )
    tests = claim.get("tests")
    require(
        isinstance(tests, dict)
        and tests
        and all(isinstance(op, str) and op in OPS for op in tests.values()),
        "expected tests with numeric comparison operators",
    )
    require(
        rows and all(k in next(iter(rows.values())) for k in tests),
        "missing table or comparison column",
    )
    values = {}
    missing = []
    for key in candidates + targets:
        if key not in rows:
            missing.append([key, "missing row"])
            continue
        values[key] = {col: number(rows[key][col]) for col in tests}
        for col, n in values[key].items():
            if n is None:
                missing.append([key, col])
    report = {}
    for target in targets:
        hits = []
        for candidate in candidates:
            if candidate not in values or target not in values:
                continue
            if all(
                values[candidate][col] is not None
                and values[target][col] is not None
                and OPS[op](values[candidate][col], values[target][col])
                for col, op in tests.items()
            ):
                hits.append(candidate)
        report[target] = hits
    cells = {key: {col: rows[key][col] for col in tests} for key in values}
    return {
        "witnesses": report,
        "cells": cells,
        "unavailable": missing,
        "uncovered": [target for target, hits in report.items() if not hits],
    }


def check(plan, manuscript, table=None, source=None):
    require(
        isinstance(plan, dict)
        and set(plan) <= {"claims", "key", "table_sha256", "source_sha256"},
        "invalid plan fields",
    )
    claims = plan.get("claims")
    require(isinstance(claims, list) and claims, "expected nonempty claims")
    report = {"flags": [], "checks": []}
    for name, data in [("table", table), ("source", source)]:
        field = name + "_sha256"
        if field in plan:
            require(
                data is not None
                and isinstance(plan[field], str)
                and re.fullmatch(r"[0-9a-f]{64}", plan[field]),
                f"invalid or unavailable {field}",
            )
        if data is not None:
            digest = hashlib.sha256(data).hexdigest()
            report[field] = digest
            if field in plan and digest != plan[field]:
                report["flags"].append(name + " version changed")
    rows = (
        parse_table(table.decode("utf-8-sig"), plan.get("key"))
        if table is not None
        else {}
    )
    prose = source.decode("utf-8-sig") if source is not None else None
    numeric = {"candidates", "targets", "tests"}
    seen = set()
    for claim in claims:
        require(
            isinstance(claim, dict)
            and not set(claim) - numeric - {"id", "text", "quote", "facts"},
            "invalid claim fields",
        )
        key = claim.get("id")
        require(label(key) and key not in seen, "missing or duplicate claim id")
        seen.add(key)
        line = location(manuscript, claim.get("text"))
        entry = {"id": key, "line": line}
        if isinstance(line, str):
            report["flags"].append(f"{key} manuscript {line}")
        require(
            "quote" in claim or "facts" in claim or numeric.intersection(claim),
            "each claim needs an excerpt, fact or comparison",
        )
        if "quote" in claim:
            require(prose is not None, "supply --source for quote checks")
            found = location(prose, claim["quote"])
            entry["source_line"] = found
            if isinstance(found, str):
                report["flags"].append(f"{key} source {found}")
        if "facts" in claim:
            require(
                isinstance(claim["facts"], list) and claim["facts"],
                "expected nonempty facts",
            )
            entry["facts"] = [
                literal_check(fact, claim["text"], rows) for fact in claim["facts"]
            ]
            if any("issue" in f for f in entry["facts"]):
                report["flags"].append(f"{key} review numeric bindings")
        if numeric.intersection(claim):
            entry.update(witnesses(claim, rows))
            if entry["unavailable"]:
                report["flags"].append(f"{key} incomplete numeric evidence")
            if entry["uncovered"]:
                report["flags"].append(f"{key} no matching row for some targets")
        report["checks"].append(entry)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manuscript", type=Path)
    parser.add_argument("plan", type=Path)
    parser.add_argument("--table", type=Path)
    parser.add_argument("--source", type=Path)
    args = parser.parse_args()
    try:
        plan = json.loads(
            args.plan.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_dict
        )
        report = check(
            plan,
            args.manuscript.read_text(encoding="utf-8-sig"),
            args.table.read_bytes() if args.table else None,
            args.source.read_bytes() if args.source else None,
        )
    except (ValueError, OSError, csv.Error) as exc:
        parser.error(str(exc))
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return int(bool(report["flags"]))


if __name__ == "__main__":
    sys.exit(main())
