# Choosing a paper's form

Match the author's task and venue first. Use a similar published paper to resolve an editorial choice when useful. A frequent form is a starting point. A rare form can work when readers can still locate the evidence. Preserve deliberate choices in a local edit. These decisions require neither a plan to approve nor a separate model.

## What the title promises

Imagine a search result without the abstract. Identify the object, the distinguishing mechanism or problem and any condition essential to interpreting the result. Keep the smallest combination that identifies the paper. Try alternatives privately only when that helps. A name needs a descriptive complement if it hides the task.

- A method can name operation and target. A benchmark can name the ability and population it measures. A systems paper might put a bottleneck and resource constraint together. A replication can name the assumption tested. A theorem needs the relevant regime or task family.
- A private question can organize a paper. Express the gap or the answer directly on the page. Removing punctuation alone leaves interrogative syntax intact. Check the broadest reading against the strongest exception. Two observations rarely establish a general decision rule.
- Replace vague benefits with a measured outcome. Keep the title short enough to recognize its subject immediately. Put a secondary detail in the abstract unless it defines the population or regime. In limited edits preserve the author's scope and any title outside it.

## Order and headings

Help a reader find the motivation, design, evidence and limit. For a conventional empirical paper, Introduction, Methods, Results and Discussion are useful orientation points. “Method” can become “Evaluation Protocol”, “Data Collection”, “Problem Formulation” or another precise name. Use venue conventions for capitalization and numbering. Related work, limitations, and a conclusion can be integrated where allowed. For a short paper the introduction may be only two sentences, but it should still explain the unresolved problem before procedural detail. Use available citations and respect closed-source or no-reference tasks.

| Contribution | A useful progression | A heading that earns its specificity |
| --- | --- | --- |
| Method | Failure of a baseline, design, matched comparison, interaction or failure case | Effect of the Update Rule |
| Benchmark | Ambiguous construct, operational definition, sampling, reliability, system differences | Agreement on Rare Categories |
| System | Workload, resource bottleneck, design, end-to-end trade-off, component cost | Tail Latency Under Bursty Arrivals |
| Replication or negative result | Earlier expectation, protocol difference, matched results, residual alternatives | Sensitivity to the Sampling Rule |
| Theory | Setting and assumptions, result, construction or proof, boundary case | Lower Bound for Fixed Depth |

These are alternative dependencies, not a section manifest. Test headings as a table of contents. “Where gains came from” invites a mechanism claim. Use a measured contrast when the analysis only partitions outcomes. Name the axis or assumption in the heading, such as “Sensitivity to Queue Length”. Avoid turning every heading into either a slogan or a generic label.

## Abstract as a selection problem

After drafting the body, state what a reader can conclude and why the most obvious alternative might fail. Choose the minimum evidence that makes this answer intelligible. The opening can be a concrete tension, a new capability or a finding. Show the design change that matters. Anchor any result to its comparator, metric, unit, scope and relevant condition. Keep the qualifier when omitting it changes the claim. A list of settings, runner-up metrics, routine hyperparameters and subsidiary ablations usually belongs in the body.

Think in **comparisons**, not raw numeral counts. “From 62% to 70%” is one comparison. A benchmark size may define its contribution. A systems result may need both cost and quality at the same operating point. Lower and upper bounds can both be necessary. If increasing precision also lowers coverage, a shorter abstract that hides coverage is worse. For a theoretical or qualitative contribution a precise statement without numbers may be strongest. Never drop a failure condition or insert an ornamental score to hit a target.

For each number ask what inference disappears if it moves to Results. If two baselines and several model sizes merely repeat the same point, retain the decisive contrast and summarize the range or exception only if supported. If a result is derived rather than observed, state its assumption beside it. Avoid a second recital of the abstract in the introduction and conclusion.

## Worked cuts

These fictional examples illustrate decisions. Do not import their numbers, order or syntax into a paper.

**Title.** “An Empirical Investigation of How Queue Budgets Influence Repeated Delays in Appointment Scheduling” can shrink to “Repeated Appointment Delays Under Fixed Queue Budgets” when budgets were held fixed. The longer version suggested a budget sweep the authors never ran. When the main observation is stronger than the design label, “Equal Miss Rates Can Hide Repeated Delays” is an alternative if supported.

**Abstract.** A draft reports the number of dates, requests and regions, the common miss rate, a list of model settings and two maxima before mentioning that some people lose several days. A shorter account puts that cost first.

> Equal miss rates can conceal repeated delays for the same person. On a month of appointment requests, two predictors missed the same share of requests, yet the longest run of daily misses for one user lasted six days with one predictor and two with the other. This difference in extremes leaves average waiting time unresolved.

The earlier sample is intentionally brief. A short English paper may fit its abstract into about 60–80 words. Treat this as the requested editorial preference, independent of conference statistics. If the abstract grows, look for a study roadmap, a second experiment or the same limitation twice. Move these to the body before trimming essential conditions. Let venue requirements, author instructions and the evidence take precedence.

The common rate can stay in Results here. Retain it if a service threshold matters. If average waiting time plays no part in the paper, the last sentence is expendable. Do not add a stock limitation or an automatic closing claim.

**中文。** 标题“固定审核预算下的误报漏检权衡研究”可改为“固定审核预算下的误报与漏检”。摘要直接点明代价，例如“误报减少可能伴随更多漏检。在相同审核预算下，调高阈值使每千条样本的误报从 12 次降至 5 次，漏检从 2 次增至 6 次。” 两组数共同描述一次取舍。省去任何一侧都会改变读者的判断。保留引文、原论文题名和逐字材料的原貌。

## Compare a draft with the literature

When an analogy would help, choose a comparable study and, if informative, a contrasting one. Compare their title promise, abstract evidence, section roles and degree of certainty with the current draft. For an ambiguous expression, retrieve a move such as “condition”, “tie”, “coverage” or “alternative”, then write your own sentence in the author's terms. See [search and comparison](style-use.md). Examine the actual paper before attributing findings. Never import its numbers or bibliography into the study.

Try one small repair where a reader could misunderstand. Recheck the revised title, first numeric claim, strongest exception and last sentence against the body. Leave good passages alone. The agent decides whether a difference is justified by venue, evidence, requested length or voice. No tool score, fixed order, preferred section count or abstract quota governs delivery. Keep working notes out of clean prose.
