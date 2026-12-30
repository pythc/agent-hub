"""Locate editorial anchors and inspect dependencies in ordered UTF-8 manuscript files."""
import argparse
import json
from pathlib import Path


REQUIRED = ("promise", "support", "inference", "answer")
OPTIONAL = ("basis", "boundary")


def normalize(text):
    return " ".join(text.split())


def trace(mapping, files):
    if not isinstance(mapping, dict) or not isinstance(mapping.get("claims"), list) or not mapping["claims"]:
        raise ValueError("Expected a nonempty claims array.")
    book = [(path, normalize(path.read_text(encoding="utf-8-sig"))) for path in files]
    positions, dependencies, issues = {}, {}, []

    def report(key, problem, detail):
        issues.append(dict(claim=key, problem=problem, detail=detail))

    for row in mapping["claims"]:
        if not isinstance(row, dict):
            raise ValueError("Each claim must be an object.")
        name = row.get("id")
        if not isinstance(name, str) or not name.strip() or name in positions:
            raise ValueError("Each claim needs a unique nonblank string id.")
        deps = row.get("requires", [])
        if not isinstance(deps, list) or not all(isinstance(i, str) and i.strip() for i in deps):
            raise ValueError("requires must be an array of claim ids.")
        dependencies[name] = set(deps)
        loc = positions[name] = {}
        for role in REQUIRED + OPTIONAL:
            if role in OPTIONAL and role not in row:
                continue
            text = row.get(role, "")
            if not isinstance(text, str):
                raise ValueError(f"{name}.{role} must be a string.")
            needle = normalize(text)
            if not needle:
                report(name, "unspecified", role)
                continue
            matches = []
            for index, (_, source) in enumerate(book):
                start = source.find(needle)
                if start >= 0:
                    matches.append((index, start))
                    if source.find(needle, start + 1) >= 0:
                        matches.append((index, source.find(needle, start + 1)))
            if len(matches) == 1:
                loc[role] = matches[0]
            else:
                report(name, "ambiguous" if matches else "not found", role)
        for earlier, later in (("basis", "inference"), ("support", "inference"), ("inference", "answer")):
            if earlier in loc and later in loc and loc[earlier] > loc[later]:
                report(name, "check order", f"{earlier} follows {later}")

    for name, deps in dependencies.items():
        for dep in sorted(deps):
            if dep not in positions:
                report(name, "unknown prerequisite", dep)
            elif "inference" in positions[dep] and "inference" in positions[name]:
                if positions[dep]["inference"] > positions[name]["inference"]:
                    report(name, "later prerequisite", dep)
    # Iterative reachability avoids recursion depth limits. Only mark actual cycle members.
    for name, deps in dependencies.items():
        pending, seen = list(deps), set()
        while pending:
            item = pending.pop()
            if item == name:
                report(name, "circular dependency", "Check which claim can be established independently.")
                break
            if item not in seen:
                seen.add(item)
                pending.extend(dependencies.get(item, ()))
    return {"locations": {k: {role: {"file": str(book[i][0]), "offset": j}
                              for role, (i, j) in loc.items()} for k, loc in positions.items()},
            "review": issues, "scope": "Offsets count characters after whitespace normalization. Semantic support requires reading."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("map", type=Path)
    parser.add_argument("files", type=Path, nargs="+")
    opts = parser.parse_args()
    try:
        result = trace(json.loads(opts.map.read_text(encoding="utf-8-sig")), opts.files)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    print(json.dumps(result, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    main()
