# Pass 2 · Review the whole draft and deliver the revision

Run this pass immediately. If a full working text is still missing, complete it first. Use the original evidence and assignment to judge the draft. Do not add process commentary to the paper.

## Repair the argument between sections

1. Read the last substantive claim of each section together with the first claim that needs it downstream. Name the finding and the unresolved question, not the section titles. Could the next section be understood and believed at that point? Find the earliest unsupported use. Move its premise there. Move a premature result to the experiment that establishes how to interpret it. Preserve genuine overview sentences.
2. Try exchanging two neighboring sections. If the swap breaks the logic, check that the text actually makes the dependence clear. If it changes nothing, decide whether the sections answer parallel questions under common conditions, repeat the same claim, or belong elsewhere. Set up parallel comparisons once and synthesize their answers. Merge repetitions. Do not force one experiment to cause the next.
3. Make a substantive connection in the text. Carry a concrete observation, quantity or unresolved alternative across the boundary. When a contrast leaves an ambiguity, state it directly to motivate the next test. Show what outcome would change the interpretation. Remove generic announcements and repetitive bridges.

For example, suppose a retrieval system's accuracy improved after both a new index and extra candidates were introduced. One way to end the main comparison is “The expanded index also doubled the number of candidates, leaving two explanations for the gain.” If a matched test exists, the next section could open “We fixed both systems at 20 candidates per query to isolate the effect of the index.” Define the test and report what it settles. If no such test exists, limit the attribution at the comparison and throughout the paper. Never borrow this example's facts.

## Review the body where needed

Read only the opening argument. Remove a process summary if the unresolved decision and its stakes survive without it. At the central design choice, reconstruct what the comparison would mean with the nearest alternative. Restore a missing rationale or qualify an inference about intent. Read a result table without its paragraph, then the paragraph without the table. Keep enough baseline and units in the display and enough interpretation in the paragraph. Trace the conclusion to an actual result, including a condition that could reverse a recommendation. Consolidate repeated caveats while protecting qualifications needed at first use and any venue-required discussion. These are editing options, not a checklist to include in the paper.

## Check the inference twice

Work backward from each headline to the specific row, passage or proof. Check splits, denominators, units, time, controls, configuration, comparison set and assumptions. Establish the reader's basis for interpreting the comparison before arguing from it. If a component test also changes data, compute or another component, only claim what survives that confound. Treat an association or score difference as such.

Read the first comparison without its following sentences. If the next sentence changes who or what was counted, move just that qualification forward. Check whether a reader could misread each comparison as pooling unequal groups.

Work forward from the strongest exception. Wherever it changes the answer, amend the subsection claim, summary, caption and conclusion. Compare the title, last abstract sentence, opening promise and last paragraph. Settle the identical question in all four. Omit unsupported future promises.

## Check the publication form where useful

Read the title and abstract alone. State the central problem or finding directly. Recast any question in authored prose, including question-shaped headings without punctuation. Leave cited titles and quotations intact. Cut repeated setup and secondary detail. In a short paper, try moving the least necessary abstract sentence into the body. Keep it in place if the shorter version changes the inference. Check that promise against the strongest limiting case. A run of figures may be better served by one comparison with its conditions. Keep a second outcome when it changes the decision. Compare a passage with a nearby genre using [the form notes](style-use.md) or authorized examples. Keep any deliberate deviation that serves this paper. A style difference alone is not a defect.

## Fit the revised text

Use the actual limit and units. Rebuild the most crowded section around one decisive comparison if the excess is substantial. Cut duplicated background, roadmaps, repeated tables in prose, incidental settings and speculative endings first. If short, supply the missing bridge between a premise and an inference, a matched comparison, or an explanation of an exception already in the evidence. Never fill space with generic claims. After cutting or adding, re-read each changed boundary.

**For file tasks with command access**, you can run the bundled script from the workspace with an absolute skill path. Put only counted material in the input files. Preserve originals.

```sh
python3 "<skill-root>/scripts/two_pass.py" draft --min 900 --max 1100 draft.md
python3 "<skill-root>/scripts/two_pass.py" final --min 900 --max 1100 --draft draft.md revised.md
```

Use the real bounds. Omit absent ones. Use `--unit han` for U+4E00–U+9FFF. Supply split files in reading order, or use `-` for standard input. The optional `--draft` takes a single full working copy. Inspect the paired boundaries. An out-of-range final returns status 1 with a suggested change. Fix and rerun on the exact delivery text. For an infeasible limit, preserve evidence and report the specific conflict when allowed. Do not treat a successful length check as a scientific verdict.

**When both stages share one chat reply**, use [single-reply estimates](single-reply.md) if useful. Check the shortened body against it before returning the paper. A named measure needs a meaning at its first substantive use. Preserve the conditions that distinguish one experiment, model version or population from another. The one-reply guide refines the estimates below for dense text.

**For a separate review when commands are unavailable or forbidden**, do a second length pass in place. For English reserve heading and notation words and divide remaining target words by about 80 for paragraph capacity. For Chinese divide the remaining target Han count by about 135. Count the paragraphs including abstract and conclusion, with tables consuming equivalent room. Compare a few long and short paragraphs by sentence lengths, then adjust. If a full range is requested, aim for its center. For instance, a roughly 1,100-word paper can fit 13 compact paragraphs in total, a 1,700-word one about 20. Do not append an extra recap or unbudgeted sections after the conclusion. If the user requests only the paper, return just the finished manuscript.
