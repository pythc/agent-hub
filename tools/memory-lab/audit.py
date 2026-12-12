"""Independently replay saved rankings, then stratify by evidence layout.
Gold spans are read only during scoring. No text is sent to a model here.
"""
import argparse
import json
from collections import defaultdict
from pathlib import Path

import numpy as np
from corpora import load, DOCUMENT, MEMORY
from evaluate import DIALOGUES, metrics
from retrievers import ALL, TURN
from summarize import csv_file, interval


def layout(gold, starts):
    if len(gold) == 1:
        return 'one'
    if len(gold) > 5:
        return 'over_budget'
    return 'adjacent' if any(t not in starts and t-1 in gold for t in gold) else 'separated'


def audit(data, runs, out):
    strata = defaultdict(list)
    checked = 0
    for name in MEMORY + DOCUMENT:
        blocks, counts = load(data, name)
        path = runs/name
        assert counts == json.loads((path/'counts.json').read_text())
        questions = [(b, q) for b in blocks for q in b.queries]
        measures = {}
        for method in ALL + (TURN if name in DIALOGUES else ()):
            if method == 'recent' and name not in DIALOGUES + ('lme',):
                continue
            run = json.loads((path/(method+'.json')).read_text())
            assert run['dataset'] == name and run['method'] == method
            assert len(questions) == len(run['rows'])
            values = []
            for (b, q), row in zip(questions, run['rows']):
                assert (b.key, q.key, q.kind, len(q.gold)) == (
                    row['block'], row['qid'], row['kind'], row['gold_n'])
                ranking = row['order']
                eligible = len(b.docs) - int(q.excluded >= 0)
                assert row['pool'] == eligible
                assert len(ranking) <= min(10, eligible) and q.excluded not in ranking
                assert all(isinstance(i, int) and 0 <= i < len(b.docs) for i in ranking)
                scores = metrics(ranking, q.gold)
                assert all(abs(v-row[k]) < 1e-12 for k, v in scores.items())
                values.append(scores)
                checked += 1
            measures[method] = values
        if name not in DIALOGUES:
            continue
        for i, (b, q) in enumerate(questions):
            group = layout(q.gold, b.starts)
            for method in ('fixed', 'smooth', 'bridge'):
                for metric in ('ndcg10', 'all5'):
                    strata[name, group, method, metric].append((
                        b.key, measures[method][i][metric], measures['turn'][i][metric]))

    rows = []
    for (dataset, group, method, metric), results in sorted(strata.items()):
        blocks, x, y = zip(*results)
        delta = np.asarray(x)-y
        n = len(set(blocks))
        lo, hi = interval(delta, blocks)[1:] if n >= 2 else ('','')
        rows.append(dict(dataset=dataset, layout=group, method=method, control='turn',
                         metric=metric, n=len(x), clusters=n, estimate=np.mean(x),
                         baseline=np.mean(y), delta=delta.mean(), low=lo, high=hi))
    out.mkdir(exist_ok=True, parents=True)
    csv_file(out/'layout.csv', rows)
    print(checked, 'rankings checked,', len(rows), 'descriptive contrasts')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    for opt in ('--data', '--runs', '--out'):
        p.add_argument(opt, type=Path, required=True)
    args = p.parse_args()
    audit(args.data, args.runs, args.out)
