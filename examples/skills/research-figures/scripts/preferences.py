"""Personal scientific figure choices. Reading recommendations never creates a profile."""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import sqlite3
import sys
from collections import defaultdict
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets/preferences"
AXES = dict(layout="构图", grid="网格", font="字体", tone="配色", markers="折线标记")


def directory():
    if os.getenv("RESEARCH_FIGURES_PREFS_DIR"):
        return Path(os.environ["RESEARCH_FIGURES_PREFS_DIR"]).expanduser().resolve()
    # A runner may change HOME for each chat. The installed skill has a stable owner.
    base = (
        ROOT.parents[2]
        if ROOT.parent.name == "skills" and ROOT.parent.parent.name == ".codex"
        else Path.home()
    )
    return base / (
        "Library/Application Support/Research Figures"
        if sys.platform == "darwin"
        else ".local/share/research-figures"
    )


def database():
    return directory() / "preferences.sqlite3"


def signature(p):
    return hashlib.sha256(
        json.dumps(p, sort_keys=True, ensure_ascii=False).encode("utf8")
    ).hexdigest()


def catalog():
    items = json.loads((ASSETS / "catalog.json").read_text("utf8"))
    if len({p["id"] for p in items}) != len(items):
        raise ValueError("Repeated preference comparison")
    for p in items:
        p["revision"] = signature(p)
    return items


def init():
    root = directory()
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(database())) as db, db:
        database().chmod(0o600)
        db.execute(
            "CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY,value TEXT NOT NULL)"
        )
        db.execute(
            "INSERT OR IGNORE INTO settings VALUES ('order_seed',?)",
            (secrets.token_hex(24),),
        )
        db.execute("""CREATE TABLE IF NOT EXISTS choices (
         id TEXT NOT NULL,revision TEXT NOT NULL,version INTEGER NOT NULL,choice TEXT,
         apply_style INTEGER NOT NULL,updated TEXT NOT NULL,
         PRIMARY KEY(id,revision))""")
        return db.execute(
            "SELECT value FROM settings WHERE key='order_seed'"
        ).fetchone()[0]


def rows():
    if not database().exists():
        return []
    with closing(
        sqlite3.connect(database().as_uri() + "?mode=ro", uri=True, timeout=2)
    ) as db:
        db.row_factory = sqlite3.Row
        return [
            dict(row) for row in db.execute("SELECT * FROM choices ORDER BY updated")
        ]


class Conflict(ValueError):
    pass


def vote(p, revision, version, choice, apply_style):
    if (
        type(version) != int
        or version < 0
        or version > 2**61
        or type(apply_style) != bool
    ):
        raise ValueError("选择的格式不正确")
    if revision != p["revision"]:
        raise Conflict("本组图已更新，请刷新后重新选择")
    if choice not in (None, "tie", "neither", *[o["image"] for o in p["options"]]):
        raise ValueError("本组没有这张图")
    now = datetime.now(timezone.utc).isoformat(timespec="microseconds")
    with closing(sqlite3.connect(database(), timeout=3)) as db, db:
        db.execute("BEGIN IMMEDIATE")
        previous = db.execute(
            "SELECT version FROM choices WHERE id=? AND revision=?", (p["id"], revision)
        ).fetchone()
        if (previous[0] if previous else 0) != version:
            raise Conflict("此组已在其他页面改动，请核对最新选择")
        # Clear leaves a revision counter, never an older ballot.
        db.execute(
            "INSERT OR REPLACE INTO choices VALUES (?,?,?,?,?,?)",
            (
                p["id"],
                revision,
                version + 1,
                choice,
                int(apply_style if choice else True),
                now,
            ),
        )


def selected(p):
    return next((o for o in p["options"] if o["image"] == p.get("choice")), None)


def current(items=None, records=None):
    saved = {
        (r["id"], r["revision"]): r for r in (rows() if records is None else records)
    }
    result = []
    for q in catalog() if items is None else items:
        r = saved.get((q["id"], q["revision"]), {})
        p = dict(
            q,
            version=r.get("version", 0),
            choice=r.get("choice"),
            apply=bool(r.get("apply_style", 1)),
            updated=r.get("updated"),
        )
        if p["choice"] not in (None, "neither", "tie") and not selected(p):
            raise ValueError("Unrecognized figure selection")
        result.append(p)
    return result


def rules(items):
    """Each dataset contributes once per dimension. No positive votes for non-choices."""
    groups = defaultdict(list)
    for p in items:
        if p["apply"] and selected(p):
            groups[p["axis"]].append(p)
    result = []

    def emit(axis, group, scope):
        wins = {selected(p)["feature"] for p in group}
        if len(wins) != 1:
            return
        winner = selected(group[0])
        alternatives = sorted(
            {o["feature"] for p in group for o in p["options"]} - wins
        )
        result.append(
            dict(
                axis=axis,
                dimension=AXES[axis],
                scope=scope,
                feature=winner["feature"],
                label=winner["label"],
                against=alternatives,
                examples=len({p["sha256"] for p in group}),
                width=group[0]["width"] if axis == "layout" else None,
            )
        )

    for axis, group in groups.items():
        if (
            axis != "layout"
            and len({p["sha256"] for p in group}) >= 2
            and len({selected(p)["feature"] for p in group}) == 1
        ):
            emit(axis, group, "跨任务")
        else:
            for task in sorted({p["task"] for p in group}):
                emit(axis, [p for p in group if p["task"] == task], task)
    return result


def profile(items):
    return {
        "total": len(items),
        "answered": sum(bool(p["choice"]) for p in items),
        "positive": sum(selected(p) is not None for p in items),
        "rules": rules(items),
    }


def tasks(question):
    from reading_task import intent

    return [t.name for t in intent(question or "")]


def guidelines(items, scopes, width):
    """Transfer only applicable directions. These rules do not rank candidates."""
    matched = [
        r
        for r in rules(items)
        if r["scope"] in [*scopes, "跨任务"]
        and (not r["width"] or (width and abs(width - r["width"]) <= 0.10 * r["width"]))
    ]
    return [
        r
        for r in matched
        if len({q["feature"] for q in matched if q["axis"] == r["axis"]}) == 1
    ]


def plan(question, width):
    """Author-only design cues. No vote writes or source filenames in jury packets."""
    import math

    if not math.isfinite(width) or width <= 0:
        raise ValueError("width_mm must be positive and finite")
    out = {"tasks": tasks(question), "width_mm": width, "directions": []}
    if os.environ.get("RESEARCH_FIGURES_NO_PREFS") == "1":
        return {**out, "status": "off"}
    try:
        items = current()
        directions = guidelines(items, out["tasks"], width)
        for r in directions:
            row = {
                k: r[k] for k in ("dimension", "label", "scope", "examples", "feature")
            }
            if r["axis"] == "layout":
                if r["feature"] == "triptych":
                    row["condition"] = (
                        "仅在三组可比较的小图适用时尝试。组数、统计量和坐标仍由当前数据决定。"
                    )
                for p in items:
                    if (
                        p["task"] == r["scope"]
                        and p["axis"] == "layout"
                        and p["apply"]
                        and selected(p)
                        and selected(p)["feature"] == r["feature"]
                    ):
                        h = selected(p)["image"]
                        path = ASSETS / "figures" / (h + ".png")
                        if (
                            path.is_file()
                            and hashlib.sha256(path.read_bytes()).hexdigest() == h
                        ):
                            row["example"] = str(path)
                            break
            if r["axis"] == "markers":
                row["condition"] = "仅适用于连续折线。保留独立观测、离散候选和例外点。"
            out["directions"].append(row)
        out["status"] = "available" if directions else "no_match"
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError):
        return {**out, "directions": [], "status": "unavailable"}
    return out


def compare(items, summary, keys, *, peer=None):
    """Use only strictly comparable contrasts. No numeric beauty score or auto-approval."""
    candidates = summary["candidates"]
    tasks_here = summary.get("tasks", [])
    width = summary["placement_mm"]

    def skip(reason):
        return dict(recommendation=None, reason=reason)

    if not any(p["choice"] for p in items):
        return skip("还没有个人选择")
    if peer is not None:
        if any(r["verdict"] != "ready" or r["candidate"] == "NONE" for r in peer):
            return skip("读者尚未认可或已有修订意见")
        if len({r["candidate"] for r in peer}) == 1 and peer[0]["candidate"] in keys:
            return skip("保留独立读者的一致选择")
    pending = [
        k
        for k, c in candidates.items()
        if c.get("checks") or c.get("marker_warnings") or c.get("blocking")
    ]
    if (
        summary.get("source_check") != "same input bytes"
        or len({k["source"] for k in keys.values()}) != 1
        or any(not k["source"] for k in keys.values())
    ):
        return skip("输入来源待核实，暂不按偏好排序")
    if any(abs(info["placement"] - width) > 0.1 for info in keys.values()):
        return skip("放置尺寸改变，请在目标宽度重检")
    cues = guidelines(items, tasks_here, width)
    # Keep useful directions visible even when a competing draft requires repair.
    # A cue never overrides a failed data or layout check or constitutes a vote.
    hints = [
        dict(
            axis=r["dimension"],
            label=r["label"],
            scope=r["scope"],
            examples=r["examples"],
        )
        for r in cues
    ]
    if pending:
        return {
            **skip("待核实图面问题。可以借鉴风格，修订后再评选。"),
            "directions": hints,
            "pending": pending,
        }
    findings = []
    # An explicit judgment of these two exact PDFs always takes precedence.
    for p in items:
        if not p.get("choice") or abs(width - p["width"]) > 0.1:
            continue
        if {o["pdf"] for o in p["options"]} == {v["pdf"] for v in keys.values()}:
            win = selected(p)
            if not win:
                return skip(
                    "本组已明确标记为都不喜欢"
                    if p["choice"] == "neither"
                    else "这两张图已明确标记为无偏好"
                )
            code = next(k for k, v in keys.items() if v["pdf"] == win["pdf"])
            return dict(
                recommendation=code,
                reason="本人在相同宽度直接选过这一组",
                evidence=[win["label"]],
            )
    designs = {k: c.get("visual", {}).get("design", {}) for k, c in candidates.items()}
    for r in cues:
        values = {k: d.get(r["axis"]) for k, d in designs.items()}
        if None in values.values() or not set(values.values()) <= set(
            [r["feature"], *r["against"]]
        ):
            continue
        winners = {k for k, v in values.items() if v == r["feature"]}
        if not winners or len(winners) == len(keys):
            continue
        findings.append(
            dict(
                axis=r["dimension"],
                scope=r["scope"],
                examples=r["examples"],
                feature=r["feature"],
                label=r["label"],
                codes=sorted(winners),
            )
        )
    if not findings:
        return {
            **skip("没有可区分全部候选的已知偏好，可按读图效果取舍"),
            "directions": hints,
        }
    preferred = set.intersection(*(set(m["codes"]) for m in findings))
    if len(preferred) != 1:
        return {**skip("不同偏好有冲突或无法区分全部候选"), "evidence": findings}
    code = next(iter(preferred))
    if (
        peer
        and len(keys) > 2
        and any(r["candidate"] in keys for r in peer)
        and not any(r["candidate"] == code for r in peer)
    ):
        return skip("该候选没有获得读者支持")
    return dict(
        recommendation=code,
        reason="读图质量相当时优先，仍需核实数据、标注和反例",
        evidence=findings,
    )


def advice(summary, keys, *, peer=None):
    if os.getenv("RESEARCH_FIGURES_NO_PREFS") == "1":
        return dict(recommendation=None, reason="本次已关闭个人偏好")
    try:
        return compare(current(), summary, keys, peer=peer)
    except (OSError, sqlite3.Error, ValueError, TypeError, KeyError):
        return dict(recommendation=None, reason="偏好库不可用，本次按原评选流程进行")


if __name__ == "__main__":
    import argparse

    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("mode", choices=["plan", "profile", "serve"])
    ap.add_argument("--port", type=int, default=18741)
    ap.add_argument("--question")
    ap.add_argument("--width-mm", type=float, default=174)
    a = ap.parse_args()
    if a.mode == "plan":
        print(json.dumps(plan(a.question, a.width_mm), ensure_ascii=False, indent=2))
    elif a.mode == "profile":
        info = profile(current())
        if a.question:
            scope = tasks(a.question)
            info["rules"] = [
                r for r in info["rules"] if r["scope"] in [*scope, "跨任务"]
            ]
        print(json.dumps(info, ensure_ascii=False, indent=2))
    else:
        from preference_server import serve

        serve(a.port)
