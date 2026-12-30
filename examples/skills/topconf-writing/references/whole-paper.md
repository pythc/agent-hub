# Restructuring a research paper

Use this guide when a change to one part of a paper affects what another part may claim. For a short passage, edit in place.

The [drafting](draft.md) and [revision](review.md) guides support complete writing requests. For a supplied full draft, start with revision. The notes below cover longer papers and optional location checks.

## Recover the existing argument

Read across the paper before deciding to keep its outline. Identify the actual audience decision or scientific puzzle. Find the unit of analysis, the best-supported comparison, and the result most likely to change an optimistic reading. Note where the author states the contribution and where the paper actually earns it. Treat a proposed experiment as a plan.

A compact record for each material promise can help. Use the paper's terminology and real locations. Keep the record outside the manuscript.

| Question to record | How it affects revision |
|---|---|
| What would a careful reader expect after the introduction? | Split a compound claim if its parts require different tests. |
| Which existing result or assumption makes the question nontrivial? | Establish it before relying on it, with its citation or conditions. |
| What would change the answer? | Name the decisive comparison, counterexample, lemma, or specific observation. |
| Which step connects that evidence to this claim? | Supply the warranted inference. If the link is missing, revise the claim. |
| Which result restricts the answer? | Repair the title, abstract, claim, discussion and conclusion wherever affected. |
| What other statements depend on this one? | Resolve dependencies before polishing downstream language. |

For long files, read the entry document and follow the supplied include order. Visit caption text, tables and the definitions beside equations. For each chunk record only stable locators, the proposition established, its conditions, and unresolved references. Compare all records before changing distant sections. Preserve working labels and update moved pointers at the source. If part of the manuscript cannot be read, state the actual coverage when reporting checks.

## Decide which paper the evidence supports

Pick the closest competing explanation. Identify what the current evidence would look like if that explanation were true. When the paper cannot distinguish the explanations, report what is observed and what is undecided. Do not upgrade a motivation to a measured benefit.

| Situation | A useful order of reasoning | Specific repair |
|---|---|---|
| A method bundles several changes | Baseline failure, design response, comparison of complete systems, controlled contrasts, residual weaknesses | Separate which system performs better from why. Give the strongest test priority over component descriptions. |
| One evaluation score hides distinct outcomes | Show the ambiguity, define the distinction, justify its measurement, show a case where interpretation changes | Explain the denominator and validation population before extrapolating. Establish what the evaluator measures before using it to rank systems. |
| Two papers appear to disagree | Locate a changed assumption or protocol, compare common cases, test the narrower explanation | Do not claim a resolution if there is no comparable test. |
| A theorem uses a restrictive regime | Introduce the obstruction, set the assumptions, state the result, explain the decisive lemma, establish the proof and its limit | Keep existence, construction, necessity, and practical performance distinct. Flag a needed but unproved lemma. |
| One finding motivates a new experiment | First contrast, unresolved alternative, second design and discriminating result, revised answer | Keep each design near its own finding. Do not represent an exploratory follow-up as preregistered. |
| A benchmark and method appear together | Decide which contribution survives if the other underperforms. Demonstrate evaluation validity and the method's conditional result separately | The new system's score on its own benchmark cannot establish the benchmark's validity. |

These are possible paths through the evidence. Respect venue constraints, the intended reader and deliberate author choices. An independent set of findings can share a method and be organized in parallel.

## Edit an existing paper

1. Write a reverse outline by stating the proposition each section establishes. “Ablations” is a label. “The difference disappears at a matched token budget” is a result. A long section with no proposition may be needed for reproducibility but rarely belongs at the center of the paper.
2. Mark the first point at which a reader must take a premise on faith. A definition or cited result may need moving. An untested assumption needs qualification. A missing experiment requires narrower language or an explicit open question. Reordering cannot supply missing evidence.
3. For each change, ask what breaks if it is omitted. Move prerequisites, combine repeated setup, cut duplicate claims, give an unexpected negative finding room to change the headline. Avoid a cosmetic reshuffle. Preserve methodological detail required for interpretation.
4. Make the repaired text carry the reasoning. A section should open with the thing the reader now needs to know. Its ending can state the implication, the one remaining alternative, or a boundary on the interpretation. Do not paste a bridging sentence onto every section.
5. Inspect the abstract and conclusion together after revising the body. Check the strongest verb, population and comparator in each. Replace an unsupported causal title even if the conclusion already hedges it. Do not generalize from a better average to universal improvement.

When asked for an outline, return informative proposed headings, the result or question each section carries, and the prerequisite or evidence location. When asked for a critique, group issues by which conclusions they change and give an exact bounded edit. For a rewrite, apply the repairs.

## Worked example with fictional evidence

A draft promises that a translation model recovers ambiguous names by using earlier context. The method describes a larger encoder. The main table reports better average accuracy. A later appendix compares the new model with itself after the preceding sentence is shuffled. The entire difference on ambiguous names persists. There is no direct test of the larger encoder alone.

**Diagnosis.** Average accuracy supports a system comparison. The shuffle is more informative about the proposed mechanism. It weakens the claim that the gain depends on that sentence. It cannot show the model ignores all context or prove that encoder size caused the difference.

**Repair.** Ask in the introduction whether the gain on ambiguous names depends on the immediately preceding sentence. Explain how the systems differ before comparing them. Define the ambiguous subset, then put the gain and the shuffle test together in the main text. Retain the overall score as context. Restrict the title to the tested dependency. End with the unresolved alternative.

**An example of a transition.** “The larger system resolves more ambiguous names. That comparison leaves open which information the system uses. To test whether the gain depends on the immediately preceding sentence, we shuffled that sentence.”

Do not assume the competing systems differed in access to context just because the encoders differed. If the timing or method of shuffling is unknown, do not add it.

## File-based reading and length check

If a draft file is available and file access is allowed, run `python3 <skill-root>/scripts/paper_outline.py --limit 1200 paper.md` to review approximate length and section boundaries. For Chinese use `--unit han` and the actual character limit. Multiple files are read in argument order. Review the opening and ending excerpts together. If setup crowds out the decisive test, remove redundant exposition or relocate details, then recount and check scope. A short setup may be appropriate for a familiar method, a long one for a difficult proof. Do not optimize for equal lengths.

This is a source-text check, not a venue-specific counter. The script recognizes standard Markdown hash headings and simple single-line LaTeX section commands. It counts raw whitespace-separated tokens or U+4E00–U+9FFF characters including headings, markup, code and references. It does not expand includes or macros. Check other formats, complex markup, captions and exclusions directly. For a required separate editorial note, count the manuscript body separately.

## Optional location and dependency check for long files

When file work is allowed and tracing many claims would help, create a small working JSON file yourself from the current draft. Use a unique short verbatim anchor for each role. Supply the manuscript files in reading order. A claim can rely on another claim's established result via `requires`. Omit optional fields that do not apply. Never fabricate an anchor to silence a warning.

```json
{"claims":[
  {"id":"context","promise":"whether the preceding sentence is necessary",
   "basis":"We define ambiguous names","support":"after shuffling the preceding sentence",
   "inference":"the gain persists","answer":"this gain does not require the preceding sentence",
   "boundary":"other context remains available","requires":[]}
]}
```

Use `python3 <skill-root>/scripts/trace_argument.py trace.json main.md`, or list individual source files in order. Required anchors are promise, support, inference and answer. A local conclusion may share an anchor with its inference. Give locating phrases from the body, with exact spelling and markup. A cross-reference to future evidence may be intentional. Review order warnings in context. If a real promise lacks support, record the empty anchor and repair or withdraw the promise.

The tool checks unique text locations, dependency cycles and possible reading-order problems. It cannot decide whether an inference follows, whether the recorded claims are complete, or whether the underlying science is correct. Recheck those judgments by reading. No trace file is needed for ordinary inline editing.
