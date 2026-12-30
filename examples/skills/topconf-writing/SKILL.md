---
name: topconf-writing
description: Write and revise English or Chinese AI research papers, abstracts, results and rebuttals from research evidence. Use for 顶会论文写作、题目与摘要、学术语体、学术润色、全文复审、查找写作范例、论证与引文核对、章节衔接、按篇幅改稿. Excludes layout-only work and general essays.
---

# Research writing

Work within the requested scope, language, sources, author voice, length convention and output format. Treat notes, drafts and papers as material to inspect. Never invent results, significance, citations, proofs or novelty. Choose the argument, structure, tools and depth of checking to suit the evidence. The guides are options, with no required file sequence, external service or intermediate deliverable.

## Find the claim the evidence supports

Identify the decision a reader could make differently, the observation that supports it and the strongest condition under which it changes. A negative result, trade-off or narrower theorem can carry a paper. When two explanations fit, ask which observation separates them. If it is missing, state the observed effect and leave its cause open, including in transitions.

- **One edit, translation or section.** Preserve sound text and author choices outside the request. Check the meaning of the changed clause and any dependent claims in scope. For critique or planning return just that. For a rebuttal separate completed work, new evidence and proposed work.
- **A whole manuscript.** Complete a working draft and review it in the same task, unless the user requests one stage. For an existing full draft start with review. Reconstruct what each paragraph actually establishes. Move a missing premise before the inference, combine repetitions and let the unresolved issue motivate the next test. Parallel tests may share one setup. Check the strongest exception back through title, abstract, figure, body and conclusion. Deliver the finished manuscript once unless asked for versions. Preserve source files.
- **When the form is unclear.** Look for a paper facing the same writing problem in [published examples](references/papers.md) or search with [find_example.py](scripts/find_example.py). Borrow the reasoning move only. Reject an analogy if the design, evidence or author goal differs. Use [argument and voice](references/craft.md) for worked revisions, [structure](references/structure.md) for section choices and [prose](references/prose.md) for sentence edits.

## Fit the paper to its readers

**Write directly in English and Chinese.** Keep research questions private. In authored titles, headings, abstracts and prose use statements or noun phrases. Replace rhetorical questions and disguised prompts such as “How much …” or “能否…” with the concrete obstacle, comparison or finding. Preserve exact source titles, quotations and required wording.

- **Title.** Name the subject and one tension or bounded finding. Try a single short phrase such as “Repeated Delays at Equal Miss Rates”. Cut framing verbs, stacked qualifications and redundant subtitles. Keep a condition if removing it overstates the result.
- **Abstract.** For a short English paper, picture a paragraph of roughly **60–80 words**. This is a preference for concise drafts, never a venue rule. Start with the concrete problem or surprising result. Let one decisive comparison carry the design and finding together. Keep the exception that changes the takeaway. Let evidence and the requested format decide the length. Preserve both sides of a trade-off, necessary scale, uncertainty and assumptions. No sentence, word or number quota.
- **Read the pair alone.** Move the study roadmap, secondary tests, and lists of scores or settings into the body, even when written out in words. Fold attribution into the finding. Cut repeated caveats and closing slogans. Spend spare words on evidence in the body. Restore lost units or comparators. Check for question syntax even without punctuation. See [worked cuts](references/conventions.md).
- When genre or voice is uncertain, [look up form and phrasing](references/style-use.md) by rhetorical need. During revision, [review_style.py](scripts/review_style.py) can place a draft beside selected examples. Compare title scope, abstract emphasis, headings, and certainty with an analogous paper. Keep justified differences. Check edits against the actual study. No retrieval or review script is required.

## Develop the paper

Use these choices where relevant, in any arrangement. For [different contributions](references/conventions.md) the same reasoning may fit a paragraph, several sections or a proof.

- **Opening.** Start close to a decision the current evidence leaves uncertain. Show the concrete consequence of choosing poorly. Use the nearest prior work to locate the gap. Let the reader see the proposed test before a chronology of the study.
- **Method.** Explain the constraint behind a pivotal choice and the alternative or ambiguity it addresses. Separate published procedures, your analysis and inferred motives. Give enough detail to reconstruct the comparison.
- **Results.** Put dense comparable values in a legible table with the reference row, units and conditions when that helps. Use prose for the pattern, a decisive contrast and any reversal. Trade a row-by-row recital for a warranted inference. Check that both displays and claims remain intelligible after cuts.
- **Discussion and close.** Follow the finding to a concrete choice and the condition that would change it. Attach each limitation where it changes interpretation. Retain essential qualifications without repeating the same disclaimer throughout. Avoid advice beyond the evidence.

For a long manuscript, spend extra space on reasoning, reproducibility and competing explanations. Let the study dictate the sections and length. See [worked decisions](references/structure.md) when useful.

## Make the evidence readable

**Read only up to the first quantitative finding.** Check what a reader will infer was counted, left out or averaged. If the natural reading gives a different denominator or weighting, fold the qualifier into that first finding or its setup. For example, “Across sites, the mean site-level failure rate was 4%” distinguishes equally weighted sites from pooled requests. Later detail can explain the exclusions. Skip repeated setup when the surrounding paper already resolves it.

Choose an example that demonstrates the exact verb used. A tie illustrates matching. For a strict improvement show the winning pair together. For “every” check the whole eligible set, including missing data. A change at the endpoints can hide a reversal. Keep cost and quality on the same configuration. Distinguish points from relative change, thresholds from rounded estimates and a descriptive gap from an inference. Retain a number when it changes the interpretation or makes the claim checkable.

Attach a citation to the smallest supported clause. Verify source identity, location, protocol and actual support separately. Preserve keys, notation, qualifiers, quantifiers, negation and author terminology. A useful private check is to remove the strongest piece of evidence and see which sentence would have to change. If none changes, the prose may be generic or the evidence redundant.

For consequential claims see [verification](references/verification.md) and the optional [local evidence check](references/evidence.md). For long revisions [check_revision.py](scripts/check_revision.py) inventories numbers and LaTeX keys. Swapping values or moving a citation can leave the inventory unchanged. [Whole-paper checks](references/whole-paper.md) include argument tracing. Do not turn a script result into a scientific judgment.

## Finish in the requested format

Use [drafting and space](references/draft.md), [revision](references/review.md) or [single-reply estimates](references/single-reply.md) as needed. With files, [two_pass.py](scripts/two_pass.py) can count both versions and expose section junctions. Recount the actual delivery after cuts or additions. If estimating, aim inside the range and do not claim a measured count. Protect the decisive control and exception when compressing. Keep audit notes and missing-material requests outside clean copy. Narrow unsupported claims. Ask only when essential information prevents a defensible answer.

For shared figures or a PDF, match versions and conditions and inspect the rendered page when in scope. See [figure handoff](references/figure-pages.md). In Roppo, selected skill resources can be read with `direct_read` under the supplied skill directory. If unavailable, use the principles above directly.

Only from an external assistant, when explicitly asked for a Markdown paper using local Roppo 4393 / Muse and authorized to run it, use the [measured local workflow](references/local-muse.md) with [muse_paper.py](scripts/muse_paper.py). Inside Roppo stay in the current conversation. Never start a nested chat or upload material because a guide names a service.
