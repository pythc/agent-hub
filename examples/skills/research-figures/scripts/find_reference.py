"""Local, bilingual, task-first index. Only Python's standard library is needed."""

import argparse
import json
import re
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

from reading_task import affinity, choose, explain, intent, methods, needs
from reference_cache import lookup
from visual_choices import PRINCIPLE, direction

INDEX = Path(__file__).resolve().parents[1] / "references/library.json"


def normalize(value):
    return unicodedata.normalize("NFKC", value).lower().strip()


def load(path=INDEX):
    doc = json.loads(path.read_text(encoding="utf-8"))
    seen, sources, figures = set(), set(), set()
    for entry in doc["examples"]:
        key, source, family = (entry[k] for k in ("id", "source", "family"))
        link = urlsplit(doc["papers"][source]["pdf"])
        if key in seen or family not in doc["families"] or not entry["tags"]:
            raise ValueError(f"Check id, family or tags for {key}")
        if link.scheme != "https" or not link.netloc or entry["page"] < 1:
            raise ValueError(f"Invalid source for {key}")
        if not all(
            entry[k].strip()
            for k in ("topic", "borrow", "caution", "figure", "observe", "adapt", "fit")
        ):
            raise ValueError(f"Incomplete reference {key}")
        region = entry["roi_440"]
        if (
            len(region) != 4
            or not all(isinstance(x, int) for x in region)
            or not (
                0 <= region[0] < region[2] <= 440 and 0 <= region[1] < region[3] <= 440
            )
            or not re.fullmatch(r"[0-9a-f]{64}", doc["papers"][source]["sha256"])
        ):
            raise ValueError(f"Invalid PDF fingerprint or bounds for {key}")
        paper = doc["papers"][source]
        figure_key = (paper["sha256"], entry["figure"])
        style = entry["style"]
        if (
            figure_key in figures
            or not re.fullmatch("[a-z0-9-]+", key)
            or entry["recipe"] not in doc["recipes"]
            or paper["area"] not in doc["areas"]
            or not paper["venue"]
            or not paper["edition"]
            or entry["use"] not in ("构图参考", "局部借鉴", "警示案例")
            or len(style["crop_mm"]) != 2
            or min(style["crop_mm"]) <= 0
            or style["aspect"] <= 0
            or any(v <= 0 for v in style["stroke_modes_pt"])
            or (style["median_text_pt"] is not None and style["median_text_pt"] <= 0)
            or any(not re.fullmatch("#[0-9a-fA-F]{6}", c) for c in style["palette"])
        ):
            raise ValueError(f"Duplicate or incomplete study {key}")
        figures.add(figure_key)
        seen.add(key)
        sources.add(source)
    if sources != set(doc["papers"]):
        raise ValueError("Unreferenced source")
    return doc


def hits(phrase, q):
    if re.search(r"[\u3400-\u9fff]", phrase):
        return phrase in q
    return bool(re.search(r"(?<![a-z0-9])" + re.escape(phrase) + r"(?![a-z0-9])", q))


def find(doc, query="", family=None, area=None, recipe=None, use=None):
    """Combine explicit case and paper names, reading tasks and compositional cues."""
    q = normalize(query)
    out = []
    number = re.search(r"(fig(?:ure)?\.?|图|table|表)\s*(\d+(?:\.\d+)?)", q)
    # An explicit figure number is a locator, not a weak relevance signal.
    named_sources = None
    if number:
        prefix = (q[: number.start()] + " " + q[number.end() :]).strip(" ,，。:：-")
        if prefix:
            names = {
                sid: [normalize(p["title"]), normalize(p["short"]), normalize(sid)]
                for sid, p in doc["papers"].items()
            }
            longest = max(
                (len(k) for keys in names.values() for k in keys if hits(k, prefix)),
                default=0,
            )
            named_sources = {
                sid
                for sid, keys in names.items()
                if any(len(k) == longest and hits(k, prefix) for k in keys)
            }
    words = set(re.findall(r"[a-z0-9][a-z0-9+-]{2,}", q))
    grams = set(re.findall(r"(?=([\u3400-\u9fff]{2}))", q)) - {
        "比较",
        "如何",
        "什么",
        "哪个",
        "变化",
        "是否",
        "不同",
        "可以",
        "多少",
        "怎样",
        "一个",
        "这个",
        "哪些",
        "研究",
        "数据",
    }
    direct = next((e for e in doc["examples"] if e["id"] == q), None)
    tasks = intent(q) if q and not number and not direct and not recipe else []
    cues = needs(q) if tasks else []
    for item in [direct] if direct else doc["examples"]:
        sid = item["source"]
        paper = doc["papers"][sid]
        layout = doc["recipes"][item["recipe"]]
        if any(
            val and val != x
            for val, x in [
                (family, item["family"]),
                (area, paper["area"]),
                (recipe, item["recipe"]),
                (use, item["use"]),
            ]
        ):
            continue
        if number:
            if named_sources is not None and sid not in named_sources:
                continue
            is_table = number[1] in ("table", "表")
            if (
                item["figure"].startswith("Table") != is_table
                or number[2] != item["figure"].split()[-1]
            ):
                continue
        score = 1 if number else 0
        matches = []
        affinity_score, matched_tasks, transfer, signals = affinity(item, tasks, cues)
        if q:

            def add_terms(terms, weight, matches=matches):
                candidates = {normalize(t) for t in terms if len(t) > 1}
                found = [t for t in candidates if hits(t, q)]
                longest = sorted(
                    t
                    for t in found
                    if t not in matches
                    and not any(t in k and t != k for k in found + matches)
                )
                matches.extend(longest)
                return weight * sum(2 + min(len(t), 6) * 0.7 for t in longest)

            tag_score = add_terms(item["tags"], 1.7)
            # Saturate repeated short synonyms on broadly tagged entries.
            score += min(18, tag_score) if tasks else tag_score
            score += affinity_score
            layout_score = add_terms(
                layout["keywords"]
                + [layout["title"], item["family"], doc["families"][item["family"]]],
                0.78,
            )
            score += min(11, layout_score) if tasks else layout_score
            if (
                tasks
                and not matched_tasks
                and tag_score < 12
                and not layout_score
                and q != item["id"]
            ):
                score *= 0.55
            if q in matches:
                score += 8
            if any(" " in k and k in q for k in matches):
                score += 5
            if hits(item["id"], q):
                score += 100
            if q == normalize(sid) or any(
                hits(normalize(k), q) for k in [paper["title"], paper["short"]]
            ):
                score += 72
            venue = normalize(paper["venue"])
            if q in venue or set(venue.split()) & words:
                score += 4
            if q in (paper["area"], doc["areas"][paper["area"]], item["use"]):
                score += 5
            if len(q) >= 2 and q in normalize(item["topic"]):
                score += 5
            score += (
                min(
                    4,
                    len(
                        words
                        & set(
                            re.findall(
                                r"[a-z0-9][a-z0-9+-]{2,}", normalize(paper["title"])
                            )
                        )
                    ),
                )
                * 0.75
            )
            if grams:
                text = item["topic"] + item["observe"] + item["borrow"] + item["fit"]
                shared = [g for g in grams if g in text]
                if len(shared) >= 2 or len(q) == 2 or score:
                    score += min(4, len(shared)) * 0.65
            if tasks and score and matched_tasks:
                # Reward a visual need that also occurs in the case-specific annotations.
                text = (
                    item["fit"]
                    + " "
                    + item["topic"]
                    + " "
                    + item["observe"]
                    + " "
                    + item["borrow"]
                )
                score += min(6, sum(2 for k in matches if k in text))
            if q.rstrip("？?") == normalize(item["topic"]).rstrip("？?"):
                score += 90
            if score == 0:
                continue
            if (
                item["use"] == "警示案例"
                and q != item["use"]
                and not direct
                and not number
            ):
                score -= 24 if tasks else 2
        result = {
            **item,
            "paper": paper["title"],
            "venue": paper["venue"],
            "edition": paper["edition"],
            "area": paper["area"],
            "link": paper["pdf"] + "#page=" + str(item["page"]),
            "matched": matches,
            "reading_tasks": matched_tasks,
            "methods": methods(item),
            "transfer_test": transfer,
            "signals": signals,
            "role": item["use"],
            "recipe_info": layout,
            "code": str(Path(__file__).with_name("reference_examples.py").resolve()),
        }
        out.append((score, result))
    ranked = sorted(out, key=lambda t: -t[0])
    if not (family or area or recipe or use) and not any(
        hits(normalize(p["short"]), q) or q == normalize(k)
        for k, p in doc["papers"].items()
    ):
        ranked = choose(ranked, tasks)
    if len(ranked) > 1 and ranked[1][1]["role"] == "对照手法":
        ranked[1][1]["contrast"] = explain(ranked[0][1], ranked[1][1])
    return [r for _, r in ranked]


def figure1_examples():
    """Author-only local examples, separate from numbered figures in papers."""
    root = INDEX.parents[1]
    examples = [
        {
            "layout": letter,
            "use": cue,
            "image": str(root / "assets" / "figure1" / f"{letter}.png"),
        }
        for letter, cue in [
            ("A", "同一任务的两条路径，对齐改变的步骤和结果"),
            ("B", "宽幅紧排，左侧基线，中间步骤，右侧用同一实例逐步演示关键操作"),
            ("C", "紧凑单栏，顶部任务，侧边步骤，分层解释输出"),
        ]
    ]
    guide = root / "references" / "figure1.md"
    demo = root / "assets" / "figure1" / "B-query.png"
    return {
        "guide": str(guide),
        "examples": examples,
        "b_demo": str(demo),
        "missing": [
            str(f)
            for f in [guide, demo, *(Path(e["image"]) for e in examples)]
            if not f.is_file()
        ],
    }


def main():
    doc = load()
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "query",
        nargs="*",
        help="English or Chinese topic, data shape, paper name or id",
    )
    ap.add_argument("--family", choices=doc["families"])
    ap.add_argument("--area", choices=doc["areas"])
    ap.add_argument("--recipe", choices=doc["recipes"])
    ap.add_argument("--use", choices=["构图参考", "局部借鉴", "警示案例"])
    ap.add_argument("--limit", type=int, default=3)
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--list", action="store_true", help="Compact index of all matches")
    ap.add_argument("--check", action="store_true")
    ap.add_argument(
        "--author",
        action="store_true",
        help="Include local design directions for the author only",
    )
    ap.add_argument(
        "--figure1",
        action="store_true",
        help="Use local illustrated method examples with --author, independent of paper numbering",
    )
    ap.add_argument("--width-mm", type=float, default=174)
    a = ap.parse_args()
    if a.check:
        print(
            len(doc["papers"]),
            "papers,",
            len(doc["examples"]),
            "references,",
            len(doc["families"]),
            "families. Local index valid. URLs not fetched.",
        )
        return
    if a.limit < 1:
        ap.error("limit must be positive")
    if not any([a.query, a.family, a.area, a.recipe, a.use, a.list]):
        ap.error("Specify query, a filter or --list")
    if a.figure1:
        if (
            not a.author
            or not a.query
            or any([a.list, a.family, a.area, a.recipe, a.use])
        ):
            ap.error(
                "--figure1 needs an author question and --author without paper filters"
            )
        results = []
    else:
        results = find(doc, " ".join(a.query), a.family, a.area, a.recipe, a.use)
    if not a.list:
        results = results[: a.limit]
    if len(results) == 1 and results[0]["role"] == "主构图候选":
        results[0]["role"] = results[0]["use"]
    for result in results if (a.json or not a.list) else []:
        result["local"] = lookup(doc, result)
        result["direction"] = direction(result["id"], result["recipe"])
        result["suggestion"] = PRINCIPLE.get(result["direction"])
    brief = None
    if a.author:
        from preferences import plan

        try:
            brief = plan(" ".join(a.query), a.width_mm)
        except ValueError as exc:
            ap.error(str(exc))
        if a.figure1:
            board = brief["figure1"] = figure1_examples()
            if not a.json:
                print(f"方法首图 · {a.width_mm:g} mm · 打开样图，按论文问题选择或改编")
                print("制图与缩印复核", board["guide"])
                for sample in board["examples"]:
                    print(sample["layout"], sample["use"], sample["image"])
                print("B 逐步演示 · 合成检索样例", board["b_demo"])
                if board["missing"]:
                    print(
                        "以下文件缺失，按 SKILL.md 的方法首图规则继续",
                        *board["missing"],
                    )
                print(
                    "只借视觉做法。任务、对象和结果从本稿推导。核对成稿中同一对象的输入、变化和去向。"
                )
                return
        elif not a.json:
            if re.search(
                r"(?<![a-z])fig(?:ure)?\.?\s*1(?![0-9]|\.[0-9])|首图|图\s*[一1](?![0-9]|\.[0-9])",
                normalize(" ".join(a.query)),
            ):
                print(
                    "若在设计方法首图，可加 --figure1 直接查看插图样例。查询论文图号或绘制统计图时沿用当前结果。"
                )
            print(
                f"作者构思 · {a.width_mm:g} mm · {brief['status']} · "
                + " / ".join(brief["tasks"])
            )
            if not brief["tasks"]:
                print(
                    "未识别出具体读图任务。可用原问题和数据关系重查，通用风格不能决定构图。"
                )
            for r in brief["directions"]:
                print(
                    r["dimension"],
                    r["label"],
                    f"（{r['scope']}，{r['examples']} 份样本）",
                    r.get("condition", ""),
                )
                if "example" in r:
                    print("已选构图示例", r["example"])
            if brief["directions"]:
                print("优先试画适用方向，再用其他构图检验最难读的比较。")
    if a.json:
        payload = {"author": brief, "references": results} if a.author else results
        print(json.dumps(payload, ensure_ascii=False, indent=2))
    elif not results:
        print("无匹配。尝试 --list、缩短检索词，或改用同类问题的公开来源。")
    else:
        for r in results:
            print(
                f"[{r['id']}] {r['topic']}  {r['family']}  {r['use']}  {r['recipe_info']['title']}"
            )
            if not a.list:
                print(r["paper"], r["venue"], r["edition"], r["figure"], r["link"])
                print("适用数据", r["fit"])
                print(
                    "选图依据",
                    r["role"],
                    " · ".join(
                        r["reading_tasks"] + r["signals"]
                        or r["matched"][:3]
                        or [r["recipe_info"]["title"]]
                    ),
                )
                print("原图观察（索引，须看图核实）", r["observe"])
                if r.get("contrast") and r["contrast"] != r["observe"]:
                    print("对照时留意", r["contrast"])
                print("原图风险", r["caution"])
                print("以下是针对新图的建议，不代表原图做法。")
                print("可借鉴", r["borrow"], "\n按场景取舍", r["adapt"])
                if r["transfer_test"]:
                    print("迁移后检验", r["transfer_test"])
                if r["direction"]:
                    print(
                        "可选绘图起点",
                        f"with style('{r['direction']}') as colors:",
                        r["suggestion"],
                    )
                print("参考资料")
                props = r["style"]
                print(
                    "取图框宽高比",
                    props["aspect"],
                    "字号中位数 (pt)",
                    props["median_text_pt"] or "未测得",
                    "近似色",
                    " ".join(props["palette"]) or "未提取",
                )
                print(
                    "模拟示例",
                    f'python3 -B "{r["code"]}" {r["id"]} --out layout-{r["id"]}.svg',
                )
                if r["local"]:
                    print("直接打开原图", r["local"]["focus"])
                    print("查看原页图注", r["local"]["page"])
                else:
                    print(
                        "查看原页和局部",
                        "study_reference.py",
                        r["id"],
                        "--pdf <file.pdf> --out <new-dir>",
                    )


if __name__ == "__main__":
    main()
