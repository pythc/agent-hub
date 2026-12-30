"""Run with python3 -B -m unittest discover -s tests from this skill directory."""

import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import check_evidence as evidence
import find_example as examples


class EvidenceTests(unittest.TestCase):
    def setUp(self):
        self.text = "Both baselines have a smaller, more accurate alternative."
        self.table = (
            b"run,score,mb\nbase1,71,40\nbase2,74,60\nsmall,71,28\nwide,75,50\n"
        )
        self.claim = {
            "id": "C1",
            "text": self.text,
            "candidates": ["small", "wide"],
            "targets": ["base1", "base2"],
            "tests": {"score": ">", "mb": "<"},
        }
        self.plan = {"key": "run", "claims": [self.claim]}

    def run_check(self):
        return evidence.check(self.plan, self.text, self.table)

    def test_shared_configuration(self):
        r = self.run_check()
        self.assertTrue(r["flags"])
        self.assertEqual(r["checks"][0]["witnesses"], {"base1": [], "base2": ["wide"]})
        self.assertEqual(r["checks"][0]["uncovered"], ["base1"])

    def test_tie(self):
        self.claim["tests"]["score"] = ">="
        self.assertFalse(self.run_check()["flags"])

    def test_single_illustration(self):
        self.claim.update(candidates=["small"], targets=["base1"])
        self.assertTrue(self.run_check()["flags"])
        self.claim["tests"]["score"] = "="
        self.assertFalse(self.run_check()["flags"])

    def test_missing_invalid(self):
        for invalid in [b"", b"NaN", b"inf", b"-Inf", b"75%", b"n/a"]:
            with self.subTest(invalid=invalid):
                self.assertTrue(
                    evidence.check(
                        self.plan, self.text, self.table.replace(b"75", invalid)
                    )["checks"][0]["unavailable"]
                )

    def test_blank_rows_and_scientific_notation(self):
        self.table = self.table.replace(b"71,28", b"7.100000001E1,28") + b"\n"
        self.assertFalse(self.run_check()["flags"])

    def test_unknown_row(self):
        self.claim["targets"] = ["missing"]
        self.assertEqual(
            self.run_check()["checks"][0]["unavailable"], [["missing", "missing row"]]
        )

    def test_bad_tables(self):
        for table in [
            self.table + b"wide,75,50\n",
            self.table + b",75,50\n",
            self.table + b"x,6\n",
            b"run,score,score\nx,1,4\n",
            b"run,score\n",
        ]:
            with self.subTest(table=table), self.assertRaises(ValueError):
                evidence.check(self.plan, self.text, table)

    def test_bad_fields(self):
        for edit in [
            {"targets": []},
            {"candidates": ["base1"]},
            {"tests": {"score": "~"}},
            {"tests": {"typo": ">"}},
            {"test": {}},
            {"targets": ["x", "x"]},
            {"id": " "},
            {"text": ""},
        ]:
            with self.subTest(edit=edit), self.assertRaises(ValueError):
                evidence.check(
                    {"key": "run", "claims": [dict(self.claim, **edit)]},
                    self.text,
                    self.table,
                )

    def test_explicit_anchors(self):
        plan = {
            "claims": [
                {"id": "Q1", "text": "Only retained [7].", "quote": "after filtering"}
            ]
        }
        good = "Intro.\nOnly retained [7]."
        src = b"Protocol\nAnalysis after filtering"
        r = evidence.check(plan, good, source=src)
        self.assertEqual(r["checks"], [{"id": "Q1", "line": 2, "source_line": 2}])
        self.assertFalse(r["flags"])
        for txt in [good + good, "Only retained. Other [7].", "All retained [7]."]:
            self.assertTrue(evidence.check(plan, txt, source=src)["flags"])
        for source in [src + src, b"before filtering"]:
            self.assertTrue(evidence.check(plan, good, source=source)["flags"])
        plan["source_sha256"] = r["source_sha256"]
        self.assertTrue(evidence.check(plan, good, source=b"Changed " + src)["flags"])

    def test_swapped_literals(self):
        plan = {"claims": [{"id": "A", "text": "A 45, B 20", "quote": "source text"}]}
        self.assertTrue(
            evidence.check(plan, "A 20, B 45", source=b"source text")["flags"]
        )

    def test_duplicate_json_and_empty_claims(self):
        with self.assertRaises(ValueError):
            json.loads(
                '{"tests":{},"tests":{}}', object_pairs_hook=evidence.unique_dict
            )
        with self.assertRaises(ValueError):
            evidence.check({"claims": []}, "x")
        self.plan["claims"].append(self.claim)
        with self.assertRaises(ValueError):
            self.run_check()

    def test_value_and_denominator(self):
        fact = {
            "row": "run1",
            "column": "correct",
            "of": "all",
            "scale": "100",
            "literal": "60",
        }
        table = b"run,correct,all,retained,score\nrun1,30,50,40,-0.5\n"

        def run(text, **change):
            plan = {
                "key": "run",
                "claims": [{"id": "x", "text": text, "facts": [dict(fact, **change)]}],
            }
            return evidence.check(plan, text, table)["flags"]

        self.assertFalse(run("Accuracy was 60%."))
        self.assertTrue(run("Accuracy was 60%.", of="retained"))
        self.assertTrue(run("Accuracy was 60%.", scale="1"))
        self.assertTrue(run("Accuracy was 60%.", row="absent"))
        self.assertTrue(run("Accuracy was 60%.", of="score"))
        for text in ["160%", "60.0%", "−60%", "60% or 60%", "60e3"]:
            self.assertTrue(run(text))
        with self.assertRaises(ValueError):
            run("60%", column="unknown")

    def test_direct_and_signed(self):
        fact = {"row": "one", "column": "score", "literal": "−50", "scale": "100"}
        rows = {"one": {"score": "-0.50"}}
        self.assertNotIn("issue", evidence.literal_check(fact, "Score −50.", rows))
        self.assertNotIn(
            "issue",
            evidence.literal_check(
                dict(fact, literal="-0.5", scale="1"), "Score -0.5.", rows
            ),
        )
        with self.assertRaises(ValueError):
            evidence.literal_check(dict(fact, scale="0"), "Score −50.", rows)

    def test_documented_cli(self):
        doc = (ROOT / "references/evidence.md").read_text(encoding="utf-8")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp)
            path.joinpath("paper.md").write_text(self.text)
            for ext in ["csv", "json"]:
                data = doc.split("\x60" * 3 + ext + "\n")[1].split("\x60" * 3)[0]
                path.joinpath("sample." + ext).write_text(data)
            cmd = [
                sys.executable,
                str(ROOT / "scripts/check_evidence.py"),
                "paper.md",
                "sample.json",
                "--table",
                "sample.csv",
            ]

            def cli(args):
                return subprocess.run(args, cwd=path, text=True, capture_output=True)

            result = cli(cmd)
            self.assertEqual(result.returncode, 1, result.stderr)
            self.assertEqual(
                json.loads(result.stdout)["checks"][0]["uncovered"], ["base1"]
            )
            self.assertEqual(cli(cmd[:-2]).returncode, 2)
            path.joinpath("sample.csv").write_bytes(
                self.table.replace(b"71,28", b"72,28")
            )
            self.assertEqual(cli(cmd).returncode, 0)


class ExampleTests(unittest.TestCase):
    def test_bilingual(self):
        for query, key in [
            ("precision latency", "vggt"),
            ("消融 交互作用", "amem"),
            ("指标冲突 检索", "locomo"),
            ("量词", "depth"),
            ("负结果", "ts"),
        ]:
            with self.subTest(query=query):
                self.assertEqual(examples.search(query)[0]["id"], key)

    def test_filters(self):
        self.assertEqual(
            {r["id"] for r in examples.search("feedback", section="related-work")},
            {"score", "corr"},
        )
        self.assertEqual(
            examples.search(venue="icml 2024", kind="theory")[0]["id"], "depth"
        )
        self.assertFalse(examples.search("unknownexample"))
        self.assertFalse(examples.search(section="unknown"))

    def test_index(self):
        items = examples.search(limit=999)
        self.assertGreaterEqual(len(items), 12)
        self.assertEqual(len({r["id"] for r in items}), len(items))
        for item in items:
            self.assertTrue(
                item["move"]
                and item["limit"]
                and item["page"] > 0
                and item["url"].startswith("https://")
            )
            self.assertRegex(item["pdf_sha256"], "^[0-9a-f]{64}$")

    def test_pdf_mismatch(self):
        with tempfile.TemporaryDirectory() as temp:
            entry = examples.search("ablation", limit=1)[0]
            folder = Path(temp)
            examples.attach_pdf(entry, folder)
            self.assertEqual(entry["pdf_status"], "missing")
            (folder / (entry["id"] + ".pdf")).write_bytes(b"an unrelated version")
            examples.attach_pdf(entry, folder)
            self.assertEqual(entry["pdf_status"], "different edition or content")
            self.assertNotIn("local_pdf", entry)

    def test_links(self):
        for doc in [ROOT / "SKILL.md", *ROOT.glob("references/*.md")]:
            for link in re.findall(r"\]\(([^)]+)\)", doc.read_text(encoding="utf-8")):
                if not link.startswith(("https://", "http://", "#")):
                    self.assertTrue(
                        (doc.parent / link.split("#")[0]).is_file(), (doc, link)
                    )


if __name__ == "__main__":
    unittest.main()
