# How the reader reaches the claim

Use the relevant section only. These are decisions, not a prescribed order or number of paragraphs.

## Before changing the structure

Recover the author's question from the strongest available result or proof. Write a private one-line summary that includes *where* the result holds. If the introduction promises an improvement while the data explain a trade-off, organize the text around the trade-off. If that changes the author's central claim, make the conflict explicit outside the manuscript when possible.

For each proposed paragraph, name the unresolved question it inherits, the new evidence or idea it supplies, and what the next paragraph can now assume. Delete a paragraph that merely previews the next one. Combine two paragraphs that repeat the same premise unless one narrows it. Split a paragraph at the point where the basis for believing the next assertion changes.

## Abstract

Choose the strongest informative opening. A result can lead when its meaning is clear without setup. A distinction should lead when the metric or task is easily misunderstood. A short contradiction can motivate an analysis paper. Make it possible to recover the problem, intervention or test, evidence and scope from the whole abstract. These functions can share sentences. Do not pad to five sentences. Use the comparison with the greatest bearing on the claim, including exceptions when omitting them would reverse the takeaway.

## Introduction

Readers need to understand why the obvious solution leaves something unresolved. Choose an entry according to the actual material.

- **Confounded evaluation.** Start from two situations that receive the same score yet require different behavior. Identify the confound and the test that separates them.
- **New method.** Trace a concrete constraint to the point where the strongest relevant alternative encounters it. Explain the design insight in ordinary technical language before any component list.
- **Analysis.** Contrast two compatible explanations of an established observation. Explain why the proposed comparison helps distinguish them. A null result matters only in the setting that gave a reason to expect a change.
- **Theory.** Show which existing step or assumption prevents the desired result. Give a precise informal result with its regime, followed by the proof idea. Reserve dense notation for the formal statement.

Move from the closest work to the residual question without implying that an entire field failed. Use a concrete payoff as soon as the reader has enough context. Contributions can appear in prose. Use a list only when distinct contributions are easier to locate separately. Give each item a claim, its scope and, where useful, a real section pointer. Do not repeat the preceding paragraph. Distinguish a released artifact, a method and a finding.

**Read the opening without the roadmap.** A reader should see a real obstacle, what it costs, and why the closest existing comparison cannot settle it. A simple example can do more than a broad field history. Do not introduce a failure the evidence never documents. An open theoretical dependency or a gap in measurement can be enough.

## Related work

Group sources by the variable that changes, such as input access, supervision, objective or evaluation budget. Identify the shared premise and explain how one decision changes what can be inferred. Attribute each result locally. Reserve broad claims about all previous work for cases with a defensible search scope. If results seem to conflict, compare conditions before claiming disagreement. If a paper supplies background only, cite it for background.

## Method or proof

Give readers the operation they should be able to reproduce. Introduce the object and constraint, show the transformation or argument and connect it to the desired property. When replacing a baseline step, state what stays fixed. Tie symbols to quantities at first use. Give intuition before a technical lemma when the proof strategy is unfamiliar. Distinguish construction, existence, approximation, and optimization guarantees. Never turn a condition on one task into a guarantee for all inputs.

Explain a non-obvious choice by contrasting what the nearest alternative would measure. In a secondary analysis, distinguish a published intervention from a grouping, conversion or diagnostic you introduced. Explain how the latter is computed and why it answers the paper's claim. If the authors give no rationale, describe the observable consequence of their design. Do not invent intent. Preserve implementation details needed to reproduce the analysis, possibly beside a table or in an appendix.

## Experiments, results and discussion

Explain the purpose of a comparison before recounting the setup if the purpose is unclear. Put the outcome and its meaningful baseline together. If uncertainty, resource budgets or data exclusions affect interpretation, keep them within reach. Explain a surprising pattern or important exception before another number. Distinguish between correlated outcomes and a demonstrated mechanism. Report an ablation conditional on what the remaining model contains.

A caption should identify what changes, what is measured and what feature of the figure matters. Verify axes, uncertainty bands and direction before describing them. A conclusion should say what a reader can now do or infer and where that inference stops. Integrate limitations at the claim that needs them, plus any section required by the venue.

When readers would need to remember several values to verify a pattern, try a table. Keep the baseline where it can be compared, separate incompatible settings, and distinguish reported from derived cells. A sentence can handle a single pair. In the surrounding paragraph explain the decision the pattern supports and the exception that limits it. If a proposed explanation could be false while every reported number stayed the same, qualify it or identify the comparison that would discriminate.

In discussion, consider what happens if a relevant constraint changes. Name the quantity that would settle a remaining choice when useful. State any decisive limit at the affected inference. Revisit it in the conclusion only if its absence would invite overreach. For a required limitations section, synthesize implications for scope or validity instead of repeating prior sentences. A negative result or an unresolved comparison is a valid ending.

## Worked decisions in a single example

Fictional scheduling study. Each policy saw the same 100 requests. Each rejection counts as a missed commitment for a service covering all requests. The counts below describe that one replay.

- Opening. “A scheduler can report a higher on-time rate among accepted jobs while completing fewer jobs on time. A service promising completion to every arrival has to count the jobs it turns away.” This identifies what is at stake without inventing a cause.
- Design. Use all arrivals as the denominator because conditioning on acceptance discards failures. Keep accepted-only performance available to distinguish the two criteria.
- Evidence. Keep the reference policy in view. Derive the last two columns from the counts.

| Policy | Arrivals | Accepted | On time | On time among accepted | On time among arrivals |
| --- | ---: | ---: | ---: | ---: | ---: |
| Reference | 100 | 100 | 80 | 80% | 80% |
| Selective | 100 | 70 | 63 | 90% | 63% |

“Reporting only accepted jobs favors the selective policy, although the reference finished 17 more requests by the deadline.” One contrast explains the reversal. The counts alone cannot tell us whether the rejected jobs were difficult.

- Close. “For a commitment covering every arrival, the reference policy met more deadlines in this replay. Choosing on the basis of revenue would also require the value of rejected and late jobs.” No universal policy recommendation follows.
- 中文示例。“只看已接收的任务，选择性接收方案的按时完成率更高。若承诺覆盖全部请求，基准方案反而多按时完成了 17 个任务。” 保留分母和基准，把选择条件放在结论旁。例子里的事实、顺序和措辞均不应照搬。

## Whole-paper and compression passes

- Reconcile the title, abstract, introduction, figures and conclusion against the same contribution. Keep terminology and the evaluation population stable.
- Read the first and last sentences of adjacent paragraphs. If the first repeats the previous last, retain the clearer version and move the argument forward. If the jump needs a missing premise, supply it from evidence or narrow the transition.
- Under a length limit, remove duplicated framing, section itineraries and low-value examples before compressing methods. Keep conditions, baselines, caveats and key comparisons. Move supplementary details only if the main argument remains intelligible on its own.
- With a reference manuscript, record a few decisions in private, such as how readers encounter a definition and where contrary evidence appears. Apply each only if it solves a real problem in this manuscript.

## Worked example of a structural edit

The following miniature study is fictional. In the rough notes, the headline comes before the reason the reader should care.

> Our method makes prediction more reliable. We compare two predictors for allocating time slots. Table 2 shows that both miss 8% of requests. A missed request can make a user wait for the next day. The longest sequence of misses for a user is six days under the baseline and two under our predictor. Both models use the same one-month log.

An edited introduction can motivate a second measurement without promising a universal gain.

> A user who misses a time slot must wait until the next day. Two predictors can therefore miss the same fraction of requests yet impose different delays on individual users. We measure the frequency of repeated misses for each user.

> We compare the two predictors on a month of requests. Both miss 8% of requests, but the longest run of daily misses for a single user falls from six days under the baseline to two under our predictor (Table 2).

Check this edit against the notes. “Must wait” strengthened “can make a user wait,” and a longest run cannot establish frequency. Repair the first paragraph before delivery.

> Missing a time slot can mean waiting until the next day. An aggregate miss rate obscures whether the same user misses a slot several days in a row. We track the longest such run under each predictor.

The revised statement now names the quantity the study actually measures. A statement about average waiting time still needs separate evidence.
