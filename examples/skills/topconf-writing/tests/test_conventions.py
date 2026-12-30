"""Local regressions for writing conventions and advisory tools."""

import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import abstract_signals as sig
import review_style as style


class Numbers(unittest.TestCase):
    def test_noise(self):
        t = r"In 2025, GPT-3 and GPT-4.1 used CIFAR-10 [42] with BERT2. https://example.org/500 \cite{a2024}"
        self.assertEqual(sig.signals(t)["values"], [])

    def test_units(self):
        d = sig.signals(
            r"For 1,250 tasks the rate rose from 72\% to 79%, a 7 percentage points gain, at $2.3\times$ throughput in 10 ms."
        )
        self.assertEqual(d["numeric_mentions"], 6)
        self.assertEqual(d["rate_or_factor_mentions"], 4)

    def test_cjk(self):
        self.assertEqual(
            sig.signals("准确率从６０％升至６５％，提高5个百分点，吞吐达到2倍。")[
                "rate_or_factor_mentions"
            ],
            4,
        )

    def test_unnumbered(self):
        self.assertEqual(sig.signals("We prove a lower bound.")["numeric_mentions"], 0)

    def test_markdown(self):
        self.assertEqual(
            sig.body("# Heading\n## Abstract\nOne\nline\n## Results\n88%"), "One\nline"
        )
        self.assertEqual(sig.body("## 1. 摘要\n结论。\n## 2 结果\n17"), "结论。")

    def test_no_chapter_leak(self):
        with self.assertRaises(ValueError):
            sig.body("# Title\n## Results\n99%")

    def test_cli_advisory(self):
        cmd = [sys.executable, str(ROOT / "scripts/abstract_signals.py"), "-"]
        r = subprocess.run(
            cmd, input="0 1 2 3 4 5 6 7 8 9", capture_output=True, text=True
        )
        self.assertEqual(r.returncode, 0)
        self.assertEqual(json.loads(r.stdout)["numeric_mentions"], 10)
        self.assertEqual(
            subprocess.run(cmd, input="", capture_output=True, text=True).returncode, 2
        )

    def test_census(self):
        c = json.loads((ROOT / "references/abstract-profile.json").read_text())
        self.assertEqual(
            sum(c[v]["N"] for v in ("ICML", "ICLR", "NeurIPS")), c["pooled"]["N"]
        )
        for group in c.values():
            for k in ("numeric_mentions", "rate_or_factor_mentions"):
                b = group[k]["buckets_0_1_2_3_4_5plus"]
                self.assertEqual(sum(b), group["N"])
                self.assertEqual(sum(b[4:]), group[k]["four_or_more"])


class Retrieval(unittest.TestCase):
    def test_all(self):
        papers = json.loads(style.INDEX.read_text())
        notes = json.loads(style.CARDS.read_text())
        self.assertEqual(
            sorted(p["id"] for p in papers), sorted(n["id"] for n in notes)
        )
        for n in notes:
            self.assertTrue(all(n[k].strip() for k in style.SECTIONS))

    def test_filtered(self):
        (item,) = style.analogies(
            "同配置", section="headings", kind="system", venue="cvpr"
        )
        self.assertEqual(item["id"], "vggt")
        self.assertEqual(list(item["notes"]), ["headings"])

    def test_english(self):
        self.assertEqual(
            style.analogies("alternative replacement", section="abstract")[0]["id"],
            "ts",
        )

    def test_none(self):
        self.assertEqual(style.analogies("noexamplehere"), [])
        self.assertEqual(style.analogies(), [])
        with self.assertRaises(ValueError):
            style.analogies("a", limit=0)

    def test_no_abstract(self):
        self.assertIsNone(style.inspect("# Test\n## Intro\n5")["abstract"])

    def test_outside(self):
        text = "# An experiment\n## Abstract\nWe report 5%.\n## Results\nA 25% change.\n~~~\n## Discussion\n~~~"
        a = style.inspect(text)
        self.assertEqual(a["abstract"]["values"], ["5%"])
        self.assertEqual(a["headings"], ["Abstract", "Results"])

    def test_cli(self):
        r = subprocess.run(
            [
                sys.executable,
                str(ROOT / "scripts/review_style.py"),
                "--section",
                "title",
                "--kind",
                "theory",
            ],
            capture_output=True,
            text=True,
        )
        self.assertEqual(r.returncode, 0)
        self.assertEqual(len(json.loads(r.stdout)["analogies"]), 2)


if __name__ == "__main__":
    unittest.main()
