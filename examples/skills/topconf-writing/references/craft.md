# Argument and voice in practice

All miniatures below are invented teaching examples. They supply no facts for a manuscript.

## Follow a reader's decision

A useful private outline gives each paragraph a short marginal note about what changes for the reader. Compare the notes to the opening promise. A list of operations often reveals a missing reason to run them. Two adjacent answers to the same question may belong together. An unexplained jump from a system effect to a mechanism needs a control or a narrower conclusion. Drop this exercise when a local edit suffices.

**An example across sections.** A cache saves work on a recorded trace. A second run disables reuse and changes the batch size. An editor has proposed the title “Caching accelerates inference.”

- If the recorded outcome is calls, use a title such as “Fewer inference calls on recurring requests.” Introduce the risk that repeats are rare. Define a repeat before using the hit rate. Show the trace's repeat frequency beside the observed savings. Total calls say little about latency.
- If the second run also changes the batch, its difference estimates the combined change. A later section could ask whether reuse still helps at a fixed batch size. Only describe that experiment if it exists. If a matched run reverses the effect for rare requests, move that condition up to the main result.
- When two settings answer independent questions, e.g. peak memory and accuracy, share the protocol. A transition implying the first result led to collecting the second would invent a chronology.

A theorem may need the task class and quantifiers first. A benchmark can begin with two systems tied on an aggregate yet failing on different inputs. A reproduction can pivot on a discrepancy between protocols. Choose the order that exposes the uncertainty early enough for the reader to judge the answer.

## Rewrite decisions, with alternatives

**Make the comparison do the work.** “We comprehensively investigate the effectiveness of our lightweight design.” If two variants both score 81.2 and use 19 and 12 MB, write “Both variants scored 81.2. The smaller one used 12 MB, down from 19 MB.” When the question concerns memory, lead with that difference. Do not infer equal underlying performance from rounded scores. A sentence claiming a gain in score needs a different comparison or a different verb.

**Keep the outcome in the foreground.** “Figure 3 clearly demonstrates that the module is effective.” If retrieval improves but fewer users finish, try “More searches returned a relevant page, yet fewer users completed the task (Fig. 3).” Keep the metric that answers the paper's question visible. If another plot merely restates these counts, remove the repeated tour of the plots.

**Keep the author's degree of certainty.** “我们认为，删去旧记录可能让检索更稳。” If the only experiment changes both storage and query rewriting, avoid tightening this into a causal assertion. With the observed outcome available, try “同时删去旧记录并改写查询后，五次运行的召回率波动变小了。删去记录本身有多大作用，仍需单独验证。” If “我们认为” marks an author interpretation, retaining it may be the clearest edit.

**Use the right scale.** “分数提高了 3%” is ambiguous. For a rate from 60% to 63%, “上升 3 个百分点” gives the absolute change and “相对提高 5%” gives the relative change. A score multiplied by 100 for display may have no percentage interpretation. For parameter counts, 10 billion is 100 亿. Preserve the source's sign and units.

**Read citations as sentences.** In “A introduced the method and showed that it transfers [A]”, check each verb. If only B evaluated transfer, split the clauses and attach the correct sources. Without B, remove or qualify the second clause. In a rebuttal distinguish a plan to run a test from a result included in the revision.

## Line editing without flattening style

When the author supplies a sample, infer a small number of local preferences such as first person, how to introduce symbols or where to place the contrast. Preserve distinctive words when precise. Keep a deliberate repetition if synonyms would suggest different variables. Do not borrow a sample's results, exact phrasing, preferences for unrelated projects or personal details.

Test a suspicious sentence by replacing the method name with an unrelated one. If it still fits, look for a concrete subject, action and consequence or delete it. Read the sentence aloud next to its neighbors. Vary the rhythm when a row of identical constructions buries a turning point. Avoid quotas for voice, punctuation, sentence length and banned words. A direct sentence may already be the best version.
