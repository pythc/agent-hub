"""Advisory signals for direct research writing."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import review_style as style


class DirectStyle(unittest.TestCase):
    def test_marks_and_scopes(self):
        text = "# Does Cost Matter?\n## 1. Abstract\nWhy wait?\n## Results\n成本是否会增加？\n## 如何控制成本"
        found = style.inspect(text)["question_candidates"]
        self.assertEqual(
            [(c["line"], c["where"]) for c in found],
            [(1, "title"), (3, "abstract"), (5, "body"), (6, "heading")],
        )

    def test_question_heading_without_mark(self):
        for text in [
            "How Much Noise Remains",
            "When Does Sampling Help",
            "能否提高准确率",
        ]:
            self.assertEqual(
                style.question_candidates("# " + text)[0]["reason"], "check_heading"
            )

    def test_preserved_evidence(self):
        text = "# A Result\n## 摘要\n信息。https://a.test/x?y\n> Can it?\n~~~md\n## Which One?\n~~~\nRun \x60cmd -?\x60.\n## 4. 参考文献\nWhy So?\n### 2020\nWhy So?\n## Appendix\nA question?"
        self.assertEqual([c["line"] for c in style.question_candidates(text)], [14])

    def test_regular_statement(self):
        self.assertFalse(
            style.question_candidates(
                "# Timing Under Load\n## Abstract\nWe measure how often calls stall.\n## Methods\n基于多任务的比较。"
            )
        )

    def test_read_only_advice(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "paper.md"
            original = "# Why Wait?\n## Abstract\nDo costs rise?\n## Sources\nWhy Wait?"
            path.write_text(original, encoding="utf8")
            out = subprocess.run(
                [sys.executable, str(ROOT / "scripts/review_style.py"), str(path)],
                check=True,
                capture_output=True,
                text=True,
            )
            self.assertEqual(
                len(json.loads(out.stdout)["draft"]["question_candidates"]), 2
            )
            self.assertEqual(path.read_text(encoding="utf8"), original)

    def test_guidance(self):
        entry = (ROOT / "SKILL.md").read_text(encoding="utf8")
        self.assertIn("statements or noun phrases", entry)
        self.assertIn("No sentence, word or number quota", entry)
        self.assertIn("60–80 words", entry)
        self.assertIn("never a venue rule", entry)
        self.assertNotIn("A question works", entry)
        notes = json.loads(style.CARDS.read_text(encoding="utf8"))
        self.assertTrue(all("may pose a question" not in c["headings"] for c in notes))
