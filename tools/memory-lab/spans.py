"""Post-ranking credit for distinct contiguous evidence runs. Never used in search."""
from math import log2
from pathlib import Path
import argparse
import json

import numpy as np
from corpora import load
from evaluate import DIALOGUES
from retrievers import ALL, TURN
from summarize import csv_file, interval


def distinct(order, gold, starts):
    run = {}
    for i in sorted(gold):
        run[i] = run[i-1] if i not in starts and i-1 in run else i
    count = len(set(run.values()))
    if not count:
        raise ValueError('missing gold')
    seen = set()
    gain = 0.
    for p, idx in enumerate(order[:10]):
        if idx in run and run[idx] not in seen:
            gain += 1. / log2(p+2)
            seen.add(run[idx])
    first = {run[idx] for idx in order[:5] if idx in run}
    ideal = sum(1. / log2(i+2) for i in range(min(count, 10)))
    return dict(run_ndcg10=gain/ideal, run_all5=int(len(first)==count),
                run_recall5=len(first)/count, run_count=count)


def analyze(data, runs, out):
    rows = []
    for name in DIALOGUES:
        blocks, _ = load(data, name)
        queries = [(b, q) for b in blocks for q in b.queries]
        groups = np.asarray([b.key for b,q in queries])
        methods = {}
        fields = ('run_ndcg10','run_all5','run_recall5','ndcg10','all5')
        for method in ALL + TURN:
            run = json.loads((runs/name/(method+'.json')).read_text())
            assert run['method'] == method and run['dataset'] == name
            assert len(run['rows']) == len(queries)
            records = []
            for item,(b,q) in zip(run['rows'],queries):
                assert (item['block'],item['qid']) == (b.key,q.key)
                records.append(dict(item,**distinct(item['order'],q.gold,b.starts)))
            methods[method] = {k:np.asarray([r[k] for r in records]) for k in fields}
        multiple = np.asarray([r['run_count']>1 for r in records])
        pairs = [(m,'turn') for m in methods]
        pairs += [('volume',c) for c in ('smooth','stationary','semantic','defer','cosine')]
        for method, control in pairs:
            results = methods[method]
            for subset, valid in [('all',np.ones(len(queries),bool)), ('multiple_runs',multiple)]:
                if not np.any(valid):
                    continue
                n = len(set(groups[valid]))
                for field in fields:
                    x, y = results[field][valid], methods[control][field][valid]
                    change = x-y
                    # Only report intervals for the research contrasts of interest.
                    lo,hi = ('','')
                    if n >= 2 and method in ('smooth','volume','fixed') and field != 'run_recall5':
                        lo,hi = interval(change,groups[valid])[1:]
                    rows.append(dict(dataset=name, subset=subset, method=method, control=control,
                                     metric=field, n=len(x), clusters=n, estimate=x.mean(),
                                     baseline=y.mean(), delta=change.mean(), low=lo, high=hi,
                                     wins=int((change>1e-12).sum()), losses=int((change < -1e-12).sum())))
    out.mkdir(exist_ok=True, parents=True)
    csv_file(out/'spans.csv',rows)
    print(len(rows),'span / turn summaries')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    for opt in ('--data', '--runs', '--out'):
        p.add_argument(opt, type=Path, required=True)
    a = p.parse_args()
    analyze(a.data,a.runs,a.out)
