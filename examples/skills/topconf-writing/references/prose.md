# Editing academic prose

Examples below are invented for editing practice. Never use their constants, tasks or findings as facts about the user's work.

## Keep the author's voice

Read an intact neighboring paragraph if available. Note the author’s preferred terminology, how they mark an inference, and whether they use first person for choices. Preserve deliberate stylistic choices. Keep technical names stable even if this repeats a word. Remove empty repetition of ideas. Respect requests to change only one sentence or retain existing order.

Distinguish an author’s choice (“We freeze the encoder”) from an empirical observation (“Error increases on partially observed sequences”) and a tentative explanation (“One possibility is that the decoder relies on position”). Avoid softening a measured result or strengthening a possible mechanism. Retain may, can and under when they encode genuine conditions.

## Join sentences through the research object

Weak draft

> The proposed approach has a filtering module. Furthermore, a ranking module is employed. These two modules facilitate effective retrieval.

If the specification says that expired entries are discarded before ranking, write

> We discard expired entries before ranking the remaining candidates by relevance.

If that order or criterion is unknown, write only what is known. Do not invent the link to make the prose flow.

A paragraph with a real hinge

> Both encoders resolve frequent abbreviations correctly. Their predictions diverge on abbreviations that occur only in the test set. We therefore report results separately for seen and unseen abbreviations.

The second sentence changes the condition while retaining the same object. The third explains why the split matters. If the split was chosen after examining errors, describe it as an exploratory analysis.

## Take the burden off abstract nouns

- “The utilization of a budget constraint allows for the reduction of search costs” hides the operation. If the method caps expansions, “We cap the number of expanded nodes per query” gives a reproducible action. A cost reduction still needs a comparison.
- “As can be clearly observed from Table 2, the proposed method demonstrates a considerable superiority” spends space evaluating the work. Prefer the measured outcome, named baseline and setting.
- “These results provide valuable insights into the complex interplay …” often repeats a closing claim. State the surprising exception, or stop after the comparison.
- Avoid serial “First / Moreover / Furthermore / Finally” when dependencies already supply order. Keep explicit sequencing when changing the order would change the algorithm.
- A single comparison often reads better in one balanced sentence. Split it when each arm carries its own conditions or the subject changes. Do not vary sentence lengths mechanically.
- Avoid ornamental synonyms. An encoder, retriever and index may refer to different things. A shorter alias is useful only if it preserves the referent.

## 中文与跨语言写作

中文稿先确定谁做了什么，哪些条件只修饰其中一个结果。英文稿用读者已经理解的对象引入新量。不能只用学术词替换普通动词。

原稿示例

> 针对现有方法在实际应用场景下所存在的效率方面的问题，本文开展了对候选集进行筛选的相关研究工作。

若材料只给出操作，可写为

> 我们在排序前剔除已过期的候选项。

若没有给出筛选规则和先后顺序，只能写“我们研究如何筛选候选项以降低计算开销”。目的和已观测的效果要分开。

中译英示例

> 缓存命中后，两个版本处理单次请求的时间相近。差异主要出现在首次访问。

> The two versions have similar latency on cache hits. Most of the difference arises on the first request.

Keep a condition next to the outcome it qualifies. Preserve whether a value is an absolute change, relative change, ratio, uncertainty interval or upper bound. Never convert a range into a mean.

## Final read

Look for sentences that could be pasted into an unrelated paper unchanged. Keep needed definitions or conventions. Replace generic praise with evidence already available. Read pronouns and demonstratives without guessing their referents. Check the scope of each qualifier, particularly only, all, on average, typically and under. Review the paragraph as a whole after splitting a sentence so repeated subjects and stranded conditions do not accumulate.
