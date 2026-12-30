# Optional offline examples and review

Read the [form notes](styles.json) directly or use Python 3 with its standard library. In the commands below replace the placeholder with the local skill directory. Only give these tools manuscript files within the authorized scope.

~~~sh
python3 "<skill-root>/scripts/review_style.py" --focus "指标冲突" --section abstract
python3 "<skill-root>/scripts/review_style.py" --kind theory --section title
python3 "<skill-root>/scripts/review_style.py" paper.md --focus "cost latency" --section results
python3 "<skill-root>/scripts/abstract_signals.py" paper.md
~~~

The first tool looks up original reading notes linked to [the paper index](examples.json). Kinds are method, benchmark, system, analysis, theory. Use analysis for a replication or negative result. A focus is a short English or Chinese phrase. Query by venue, kind, or focus and optionally select a section. A section chooses which note to show. Use title, abstract, introduction, headings, method, results, discussion or conclusion. The wording suggestions are original, conditional examples. They do not quote a paper. Neither tool contacts a service. A sparse or empty match is a reason to choose a different analogy or skip it. To locate a matching authorized local PDF use [the existing index search](papers.md).

Treat published questions as examples of focus. Adapt that focus into direct wording in new text and preserve the bibliographic title. The optional `question_candidates` list gives line numbers for question marks and some question-like headings, even without punctuation. It skips common fenced code, block quotes, URLs and ATX source sections below the title. Check quoted text, proper names, markup, missing punctuation and indirect questions by eye. A candidate can be a valid statement. An empty list does not establish style compliance. The tool never edits, scores or rejects prose.

With a manuscript the first tool shows the current title, section labels, abstract signals and analogies together for manual comparison. It recognizes ATX Markdown headings, including optional section numbers. A missing field may reflect formatting. Check TeX, tables and nonstandard markup directly. No manuscript content is saved. The second tool accepts an abstract alone, Markdown with an Abstract or 摘要 heading, or stdin via a dash.

## How to read a count

A scan of 12,253 distinct main-track title records in local 2025 [ICML](https://icml.cc/static/virtual/data/icml-2025-abstracts.json), [ICLR](https://iclr.cc/static/virtual/data/iclr-2025-abstracts.json) and [NeurIPS](https://neurips.cc/static/virtual/data/neurips-2025-abstracts.json) schedules found 1,103 abstracts with five or more detected numeric mentions. Of 610 abstracts mentioning a latency, throughput, speedup, memory footprint, memory consumption or inference speed term, 165 reached that count. These are lexical samples, not field rules. See [calibration](abstract-profile.json) for the data snapshot and method.

The broader count approximates Arabic numerals including counts, rates, bounds and settings. The narrower count covers explicit percentages, percentage points and multiplicative units. Plain year-like integers from 1900 to 2099, common model identifiers, links and simple bracketed references are skipped heuristically. Number words, some formulas, model suffixes, date-like sample sizes, ranges with a shared unit and dimension labels can fool the scan. Inspect the matched text. A count cannot tell which mentions are independent results or how many are necessary. Never treat a count as a style grade or a reason to truncate an abstract.
