# Published structures to study

These are original reading notes, not source material for new claims. Pick one or two matches by the problem the text must solve. When examples disagree, prefer the structure that lets a reader check the present work. Open the underlying text if attributing a claim to a paper. In a supplied-material-only task use the notes for form alone.

## Finding a useful analogy

Use this page directly or search [the offline index](examples.json) with the standard library. Start with the problem, e.g. “消融 交互作用” or “conflicting evidence”. Results include a suggested move, a reason to reject it and a source location. This is lexical retrieval over original notes. A keyword match does not establish relevance.

```sh
python3 "<skill-root>/scripts/find_example.py" '精度 延迟' --section results
python3 "<skill-root>/scripts/find_example.py" 'feedback' --section related-work --limit 2
python3 "<skill-root>/scripts/find_example.py" --kind theory --venue ICML
```

Replace the placeholder with the quoted skill path. Filters are exact, case-insensitive. Kinds are `method`, `system`, `theory`, `benchmark` and `analysis`. Sections include `introduction`, `abstract`, `motivation`, `related-work`, `method`, `results`, `discussion` and `theory`. An empty list means no indexed match. Drop a filter, use a shorter phrase or rely on the author's material. Never force a nearest template.

Optional `--pdf-dir DIR` looks for `<id>.pdf` only in the specified collection. A matching digest identifies the indexed edition and page, without opening an external service. A different digest needs manual page verification. Keep any personal library outside the skill.

## A dataset, benchmark or measurement

- [LoCoMo, ACL 2024, Tables 1 and 3](https://aclanthology.org/2024.acl-long.747.pdf#page=7). Establish what changes in dialogue length, then distinguish memory retrieval from successful answering. One observation-based comparison moves the two scores in different directions. In results, place the two outcomes together.
- [LongMemEval, ICLR 2025, end of introduction](https://proceedings.iclr.cc/paper_files/paper/2025/file/d813d324dbf0598bbdc9c8e79740ed01-Paper-Conference.pdf#page=2). Distinguish the abilities being measured from the system stages a designer can modify. Route each headline finding to a specific analysis subsection. Use this when the study offers both an evaluation and design guidance.
- [OP-Bench, EMNLP 2026, Figure 1](https://aclanthology.org/2026.emnlp-main.1168.pdf#page=1). Use contrasting replies to make the cost of misplaced personalization visible before taxonomy and scoring. Effective for concepts readers might otherwise interpret differently.
- [Trust but Verify, ICCV 2025, Figure 5 and §4.3](https://openaccess.thecvf.com/content/ICCV2025/papers/Prabhu_Trust_but_Verify_Programmatic_VLM_Evaluation_in_the_Wild_ICCV_2025_paper.pdf#page=7). Separate useful detail from truthfulness, then ask whether the automated measures align with human judgments. Useful when one leaderboard value obscures a trade-off.

## A method or system

- [A-Mem, NeurIPS 2025, §4.4 and Table 3](https://proceedings.neurips.cc/paper_files/paper/2025/file/19909c36f51abc4856b4560aff3d36d6-Paper-Conference.pdf#page=7). Follow how adding one item changes prior representations. Return to those operations in the ablation. A partially crossed ablation cannot establish every interaction.
- [VGGT, CVPR 2025, Figure 1 and Table 1](https://openaccess.thecvf.com/content/CVPR2025/papers/Wang_VGGT_Visual_Geometry_Grounded_Transformer_CVPR_2025_paper.pdf#page=5). A first-page image names the input and outputs. The evaluation separates the direct and post-optimized variants. Tie performance and cost to the same configuration.
- [Distill Gold from Massive Ores, ECCV 2024, §§3.2–4.1](https://www.ecva.net/papers/eccv_2024/papers_ECCV/papers/03030.pdf#page=5). Check whether data can be removed before proposing a criterion for choosing it. Put the empirical motivation ahead of an otherwise arbitrary choice.

## A disagreement or negative finding

- [Intrinsic self-correction, ICLR 2024, Table 1](https://proceedings.iclr.cc/paper_files/paper/2024/file/8b4add8b0aa8749d80a34ca5d941c355-Paper-Conference.pdf#page=3) and [SCoRe, ICLR 2025, §§3–5](https://proceedings.iclr.cc/paper_files/paper/2025/file/871ac99fdc5282d0301934d23945ebaa-Paper-Conference.pdf#page=4). Compare prompting with training while keeping test-time feedback explicit. The common word “self-correction” does not make two protocols equivalent. Organize related work along the changed condition.
- [Language models for time series, NeurIPS 2024, §4](https://proceedings.neurips.cc/paper_files/paper/2024/file/6ed5bf446f59e2c6646d23058c86424b-Paper-Conference.pdf#page=5). Replace or remove the component thought to explain a gain. Separate predictive performance, computation and attribution. A question heading works when the subsection actually answers it.

## A formal or conceptual result

- [Varying transformer depth, ICML 2024, Theorems 5.2–5.3](https://proceedings.mlr.press/v235/chen24bp.html). Pair a limitation and a construction under a shared task definition. Keep the task family in scope when translating the theorem into prose.
- [How much can language models memorize?, ICML 2026, Figures 1–2](https://proceedings.mlr.press/v306/morris26a.html). First separate two meanings of memorization, then use settings in which the distinction changes the interpretation of a measurement. This can justify a definitions section before experiments.
