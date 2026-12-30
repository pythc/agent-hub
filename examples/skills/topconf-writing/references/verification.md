# Evidence and venue checks

## Revision integrity

For a substantial edit keep a small private record for each load-bearing claim. Record the statement, intended scope, supporting source or location, relevant comparison, strongest contrary result, and what would overstate it. A row can refer to a theorem, raw observation, controlled comparison or a statement by another author. A plan for an experiment is evidence of intent only.

Look in both directions. Find the support for every strong summary claim, then look for results in the tables or proofs that would change the conclusion if omitted. Never combine a best speed and a best quality from different configurations. Distinguish train and test information, data split, estimated and measured cost, one seed and averages, relative drops and percentage points, and sufficient and necessary assumptions. Check that revisions have not changed an object, quantifier, exception, unit, inequality or direction merely for readability.

For longer local plain-text or LaTeX edits, if useful run `python3 <skill-root>/scripts/check_revision.py original.tex revision.tex`. It reads two files and reports numeric tokens and LaTeX citation or reference keys that changed. Interpret the report in context. Equivalent formatting can trigger differences. Exchanging two numbers, moving a citation to the wrong clause or deleting a qualification can leave the same tokens. Inspect such cases by reading. The script is unnecessary for inline edits.

## Literature and policies

Treat exemplar text as writing evidence only. Verify bibliographic identity against proceedings or a primary source when adding a reference. Check the actual support, including protocol and population. Preserve the user's bibliography keys. If the source material is closed, use only supplied works and state gaps outside clean prose when allowed. A real paper with a mismatched claim is still a citation error. Give priority to the user's requested format.

Only when venue compliance matters, check the current official year, track and submission stage. The examples below are dated starting points. They do not specify a universal paper layout.

- [NeurIPS 2026](https://neurips.cc/Conferences/2026/ReviewerGuidelines) and [checklist](https://neurips.cc/public/guides/PaperChecklist) distinguish contribution types and ask that generalizations be supported.
- [ICML 2026 reviews](https://icml.cc/Conferences/2026/ReviewerInstructions) separate presentation from soundness, significance and originality. Check the [main call](https://icml.cc/Conferences/2026/CallForPapers) for impact statements.
- [ICLR 2026 review](https://iclr.cc/Conferences/2026/ReviewerGuide) asks about the problem, motivation, evidence and importance. The [author guide](https://iclr.cc/Conferences/2026/AuthorGuide) specifies when to disclose LLM use.
- [ACL 2026](https://2026.aclweb.org/calls/main_conference_papers/) and [EMNLP 2026](https://2026.emnlp.org/calls/main_conference_papers/) use ARR. Check its [review form](https://aclrollingreview.org/reviewform) and [submission rules](https://aclrollingreview.org/cfp) for limitations and assistance disclosure.
- [CVPR 2026](https://cvpr.thecvf.com/Conferences/2026/ReviewerTrainingMaterial), [ICCV 2025](https://iccv.thecvf.com/Conferences/2025/ReviewerGuidelines) and [ECCV 2026](https://eccv.ecva.net/Conferences/2026/ReviewerContributionTypes) illustrate what changes with the type of contribution.

Do not claim that a manuscript is verified, submission-ready, reviewed by people, or accepted based solely on style checks.

## Design provenance

These original instructions draw on the contribution framing and reference checks in [Orchestra Research](https://github.com/Orchestra-Research/AI-Research-SKILLs/tree/main/20-ml-paper-writing/ml-paper-writing), evidence mapping in [ARIS](https://github.com/wanshuiyin/Auto-claude-code-research-in-sleep/tree/main/skills/paper-plan), and conditional examples in [CCFA](https://github.com/ginobilinie/ccfa-skills/tree/main/ccf-paper-writer). No external package or agent framework is required.

For a claim tied to a particular line, passage or comparison, [local evidence checks](evidence.md) can flag a changed anchor, a missing measurement or a strict claim supported only by a tie. Keep the original scope and an adverse case beside any saved plan. Validate the plan against the question before using it.

Additional design references include [K-Dense](https://github.com/K-Dense-AI/scientific-agent-skills/tree/main/skills/scientific-writing) for tracking changes to supported claims, [2XUID](https://github.com/2XUID/academic-research-writing/blob/main/references/writing-and-synthesis.md) for paragraph roles, [sciwrite](https://github.com/labarba/sciwrite/tree/main/skills/sciwrite) for preserving voice in scoped edits, [paper-skill](https://github.com/cLin-c/paper-skill/blob/main/references/verification-policy.md) for citation placement and [academic-paper-writing](https://github.com/Gavin-Tao/claude-skills/blob/main/academic-paper-writing/SKILL.md) for comparison wording. These are design influences. All checks here run locally without those packages.
