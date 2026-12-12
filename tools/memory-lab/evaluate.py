"""Run standalone retrieval. Stores positions and metrics only; no private history."""
import argparse
import json
from math import log2
from pathlib import Path
from time import perf_counter

import numpy as np
from corpora import MEMORY, DOCUMENT, load, signature
from retrievers import ALL, VECTOR, TURN, TextIndex, TurnIndex, VectorIndex


ENCODED = VECTOR + TURN
DIALOGUES = ('locomo', 'timl-zh', 'timl-en', 'qmsum', 'qmsum-val', 'qmsum-train')


def metrics(ranking, gold):
    if not gold or len(set(ranking)) != len(ranking):
        raise ValueError('invalid evidence or duplicates')
    at5 = set(ranking[:5]).intersection(gold)
    gains = [gold.get(v, 0) for v in ranking[:10]]
    ideal = sorted(gold.values(), reverse=True)[:10]

    def dcg(values):
        return sum((2.**val-1) / log2(i+2) for i, val in enumerate(values))

    return {'hit1': int(bool(gains and gains[0])),
            'hit5': int(bool(at5)), 'recall5': len(at5) / len(gold),
            'all5': int(len(at5) == len(gold)),
            'all10': int(set(gold).issubset(ranking[:10])),
            'mrr10': next((1. / (i+1) for i, g in enumerate(gains) if g), 0.),
            'ndcg10': dcg(gains) / dcg(ideal)}


def evaluate(name, blocks, method, cache=None):
    doc_offset = chunk_offset = q_offset = 0
    if method in ENCODED:
        if str(cache['signature']) != signature(blocks):
            raise ValueError('different corpus order or text')
        docs, sizes, queries = cache['docs'], cache['lengths'], cache['queries']
    for block in blocks:
        if method in ENCODED:
            lengths = sizes[doc_offset:doc_offset+len(block.docs)]
            end = chunk_offset + lengths.sum()
            if method in TURN:
                index = TurnIndex(docs[chunk_offset:end], lengths, block.starts, method)
            else:
                index = VectorIndex(docs[chunk_offset:end], lengths, method)
            chunk_offset = end
            doc_offset += len(block.docs)
        else:
            index = TextIndex(block.docs, method)
        for q in block.queries:
            x = queries[q_offset] if method in ENCODED else q.text
            q_offset += 1
            t = perf_counter()
            ranking = index.search(x, k=10, excluded=q.excluded)
            elapsed = perf_counter() - t
            if q.excluded in ranking or any(i < 0 or i >= len(block.docs) for i in ranking):
                raise ValueError('ineligible evidence')
            yield {'block': block.key, 'qid': q.key, 'kind': q.kind, 'gold_n': len(q.gold),
                   'pool': len(block.docs) - int(q.excluded >= 0), 'order': ranking,
                   'us': round(1e6 * elapsed, 1), **metrics(ranking, q.gold)}
    if method in ENCODED:
        assert (doc_offset, chunk_offset, q_offset) == (len(sizes), len(docs), len(queries))


def run(args, name):
    blocks, counts = load(args.data, name)
    targets = args.methods or list(ALL + TURN)
    output = args.output / name
    output.mkdir(exist_ok=True, parents=True)
    (output / 'counts.json').write_text(json.dumps(counts))
    for method in targets:
        if method in TURN and name not in DIALOGUES:
            continue
        if method == 'recent' and name not in DIALOGUES + ('lme',):
            continue
        start = perf_counter()
        cache = None
        if method in ENCODED:
            cache = np.load(args.cache / (name + '.npz'), allow_pickle=False)
        rows = list(evaluate(name, blocks, method, cache))
        info = {'dataset': name, 'method': method, 'seconds': perf_counter()-start}
        if cache is not None:
            info.update(model=str(cache['model']), device=str(cache['device']),
                        build_seconds=float(cache['seconds']))
            cache.close()
        assert counts['scored'] == len(rows)
        tmp = output / (method + '.tmp')
        tmp.write_text(json.dumps(dict(info, rows=rows), separators=(',', ':'), allow_nan=False))
        tmp.replace(output / (method + '.json'))
        print(name, method, len(rows), round(info['seconds'], 2), 's', flush=True)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--data', type=Path, required=True)
    p.add_argument('--cache', type=Path, required=True)
    p.add_argument('--output', type=Path, required=True)
    p.add_argument('--methods', nargs='+', choices=ALL + TURN)
    p.add_argument('datasets', nargs='+', choices=DOCUMENT + MEMORY)
    args = p.parse_args()
    for dataset in args.datasets:
        run(args, dataset)
