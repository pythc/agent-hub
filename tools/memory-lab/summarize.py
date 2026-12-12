"""Per-method summaries and paired whole-history intervals. Never averages rankings."""
import argparse
import csv
import json
from pathlib import Path
import numpy as np
from corpora import MEMORY, DOCUMENT
from evaluate import DIALOGUES
from retrievers import ALL, TURN

METRICS = ('hit1','hit5','recall5','all5','all10','mrr10','ndcg10')


def csv_file(path, rows):
    if not rows:
        raise ValueError('no rows')
    with path.open('w', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator='\n')
        writer.writeheader()
        writer.writerows(rows)


def interval(delta, clusters, iterations=10000):
    # Micro-average in each resampled dataset, with intact clusters.
    _, idx = np.unique(clusters, return_inverse=True)
    count = np.bincount(idx)
    values = np.bincount(idx, weights=delta)
    n = len(count)
    if n < 2:
        raise ValueError('not enough independent units')
    gen = np.random.default_rng(61212)
    resampled = []
    for offset in range(0, iterations, 250):
        choices = gen.integers(n, size=(min(250, iterations-offset), n))
        resampled.append(values[choices].sum(axis=1) / count[choices].sum(axis=1))
    lo, hi = np.quantile(np.concatenate(resampled), [.025, .975])
    return n, lo, hi


def summarize(parent, out):
    out.mkdir(exist_ok=True, parents=True)
    summary, pairs, counts, topics, sensitivity = [], [], [], [], []
    for name in MEMORY + DOCUMENT:
        folder = parent/name
        if not folder.exists():
            continue
        c = json.loads((folder/'counts.json').read_text())
        counts.append(dict(dataset=name, total=c['total'], scored=c['scored'],
                           excluded=c['total']-c['scored'], reasons=json.dumps(
                               {k:v for k,v in c.items() if k not in ('scored','total')})))
        series = {}
        reference = None
        for method in ALL + TURN:
            path = folder/(method+'.json')
            if not path.exists():
                continue
            run = json.loads(path.read_text())
            rows = run['rows']
            keys = [(r['block'],r['qid'],r['kind'],r['gold_n'],r['pool']) for r in rows]
            if reference is None:
                reference = keys
            if (keys != reference or len(rows) != c['scored'] or len(keys) != len(set(keys))
                    or run['method'] != method or run['dataset'] != name):
                raise ValueError('incomplete or misaligned data')
            series[method] = s = {k:np.array([r[k] for r in rows]) for k in METRICS}
            if any(not np.all((x>=0) & (x<=1.000001)) for x in s.values()):
                raise ValueError('metric range')
            times = np.array([r['us'] for r in rows])
            summary.append(dict(dataset=name, method=method, n=len(rows),
                                **{k:round(v.mean(),8) for k,v in s.items()},
                                median_us=float(np.median(times)), p95_us=round(np.quantile(times,.95),2),
                                search_run_s=round(run['seconds'],3),
                                encode_cache_build_s=round(run.get('build_seconds',0),3)))
            for kind in sorted({r['kind'] for r in rows}):
                condition = np.array([r['kind']==kind for r in rows])
                topics.append(dict(dataset=name, method=method, kind=kind, n=int(condition.sum()),
                                   **{k:round(v[condition].mean(),8) for k,v in s.items()}))

        if not reference:
            raise ValueError('empty data')
        group = np.array([k[1] if name in DOCUMENT else k[0] for k in reference])
        nref = np.array([k[3] for k in reference])

        def compare(a, b, metric, many=False):
            if a not in series or b not in series:
                return
            mask = (nref > 1) if many else (nref > 0)
            x, y = series[a][metric][mask], series[b][metric][mask]
            delta = x-y
            units, low, high = interval(delta, group[mask])
            pairs.append(dict(dataset=name, method=a, control=b, metric=metric,
                              subset='multiple' if many else 'all', n=len(x), clusters=units,
                              estimate=x.mean(), baseline=y.mean(), delta=delta.mean(),
                              low=low, high=high, wins=int((delta>1e-12).sum()),
                              losses=int((delta < -1e-12).sum())))
        for m in ('bm25','tail1','tail3','erase','shared'):
            compare(m,'cosine','ndcg10' if name in DOCUMENT else 'recall5')
        if name in DIALOGUES:
            if name == 'locomo':
                for m in ('shared','erase','fixed','smooth'):
                    compare(m,'cosine','all5',True)
            for m,c0 in [('carry','fixed'), ('fixed','turn'), ('smooth','turn'), ('smooth','fixed'),
                         ('bridge','smooth'), ('smooth','scrambled'), ('smooth','cosine')]:
                compare(m,c0,'ndcg10')
            p = folder/'permutations.json'
            if p.exists():
                results = json.loads(p.read_text())
                if [(r['block'],r['qid']) for r in results] != [k[:2] for k in reference]:
                    raise ValueError('permutation pairing')
                avgs = np.asarray([r['scores'] for r in results])
                series['permutation_mean'] = {'ndcg10':avgs.mean(axis=1)}
                compare('smooth','permutation_mean','ndcg10')
                sensitivity.append(dict(dataset=name, n=avgs.shape[1], mean=avgs.mean(),
                                        min=avgs.mean(axis=0).min(), max=avgs.mean(axis=0).max()))
    for fname, rows in [('scores',summary),('intervals',pairs),('counts',counts),
                        ('slices',topics),('permutations',sensitivity)]:
        if rows:
            csv_file(out/(fname+'.csv'),rows)
    print(len(counts),'datasets/splits,',sum(r['scored'] for r in counts),'questions,',
          len(summary),'evaluations,',len(pairs),'contrasts')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('runs', type=Path)
    p.add_argument('out', type=Path)
    args = p.parse_args()
    summarize(args.runs, args.out)
