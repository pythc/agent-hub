# A check for claims whose wording can change the answer

Often the quickest check is to read the sentence and the table together. For a long revision, retain only the decisive claims, each with the exact clause, population, unit or exclusion, comparator, location, exception and remaining interpretation. Use the same IDs as an argument trace if useful. These notes stay outside the paper. No registration is required to write.

**When checking a citation**, separate identity (right work and version), support (does this passage say it?), scope (same population, metric and setting?) and placement (does the key still modify that clause?). For a planned experiment, make sure the claim describes a plan. For a proof, check the hypotheses, quantifier order and exact step used. For numbers, check raw scale, any transformation and denominator before rounding. Read the most adverse result against the abstract. A check on the final text catches drift introduced by shortening it.

## Optional local replay

Suppose a manuscript says “Both baselines have a smaller, more accurate alternative.” A table has one unique configuration per row. For this invented example, save the following as `runs.csv`.

```csv
run,score,mb
base1,71,40
base2,74,60
small,71,28
wide,75,50
```

The following is a complete `plan.json` for the sentence.

```json
{
  "key": "run",
  "claims": [{
    "id": "C1",
    "text": "Both baselines have a smaller, more accurate alternative.",
    "targets": ["base1", "base2"],
    "candidates": ["small", "wide"],
    "tests": {"score": ">", "mb": "<"}
  }]
}
```

```sh
python3 "<skill-root>/scripts/check_evidence.py" paper.md plan.json --table runs.csv
```

For each named target at least one candidate must meet **all** tests on that same row. Here `base2` has `wide`. For `base1`, `small` only ties and `wide` uses more memory. Narrow the sentence or report the two comparisons separately. For a cited example, use just the actual pair in its own check, even when the entire group passes. A different row cannot rescue the illustration. Use `>=` only if the wording permits a tie. Operators are `< <= = >= >` on finite decimal cells with common units. Empty, nonnumeric and missing observations trigger review. A partial table cannot establish a universal negative.

**For an exact published number**, add a `facts` list to a claim (or use it in place of `targets`, `candidates` and `tests`). Bind each literal to a row and column. For example, with counts in a table keyed by run, this checks a percentage among all cases.

```json
{"id":"C3","text":"Overall accuracy reached 60%.","facts":[
  {"row":"v2","column":"correct","of":"total","scale":"100","literal":"60"}
]}
```

Here 30 correct out of 50 satisfies the binding. Substituting 40 attempted cases for 50 total would give 75 and trigger review. `of` names a positive denominator column on the same row. Omit it for a direct measurement. `scale` defaults to "1". An already reported percentage needs no further conversion. The exact numeric string, without its unit, must appear once in the anchor. Use short unambiguous anchors and plain decimals. Rounding, LaTeX macros and thousands separators can require manual checking. Always confirm that the chosen denominator, rounding convention and display units are appropriate.

For a source passage, use a claim like `{"id":"C2","text":"Only completed trials counted [7].","quote":"We excluded interrupted trials."}` and provide `--source protocol.txt`. Use the original exact text including the reference key and relevant qualifier. For source-only checks omit `key` and `--table`. Each invocation accepts one UTF-8 source and/or CSV. Keep exact line breaks in multiline excerpts. The JSON report includes input digests. To flag a changed file, copy the verified `table_sha256` or `source_sha256` to the top level of the plan before the next run.

Exit 0 means the specified checks raised no flag, 1 means review a flag and 2 means invalid inputs. The report shows matching rows, selected cells, missing values, uncovered targets and anchor locations. Absence, duplication or editing of the anchored passage calls for rereading. The script does not extract claims, ensure the list is exhaustive, interpret a citation, verify source identity or infer which numbers belong together. Check the selected cells against the sentence yourself. An intact phrase can move to a misleading context. Inspect the surrounding text before accepting the revision.
