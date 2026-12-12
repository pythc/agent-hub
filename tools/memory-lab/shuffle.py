"""Sensitivity check with 32 independent within-session permutations.

Never used to select or combine candidates. Each permutation is evaluated alone.
"""
import argparse
import json
from pathlib import Path
import numpy as np
from corpora import load, signature
from retrievers import best, turn_vectors, path_smooth
from evaluate import metrics, DIALOGUES


def evaluate(name, data, cache, output, repeats=32):
    blocks, _ = load(data, name)
    with np.load(cache / (name+'.npz'), allow_pickle=False) as source:
        if str(source['signature']) != signature(blocks):
            raise ValueError('mismatched cache')
        v, sizes, q = source['docs'], source['lengths'], source['queries']
    random = [np.random.default_rng(i) for i in range(9001, 9001+repeats)]
    d0 = v0 = q0 = 0
    rows = []
    for block in blocks:
        n = len(block.docs)
        lengths = sizes[d0:d0+n]
        vectors = turn_vectors(v[v0:v0+lengths.sum()], lengths, block.starts, 'turn')
        qp = q[q0:q0+len(block.queries)]
        d0 += n
        v0 += lengths.sum()
        q0 += len(qp)
        trials = []
        for rng in random:
            shuffled = np.concatenate([path_smooth(vectors[a:b], 'scrambled', rng)
                                       for a, b in zip(block.starts, (*block.starts[1:], n))])
            scores = qp @ shuffled.T
            trials.append([metrics(best(x, 10), question.gold)['ndcg10']
                           for x, question in zip(scores, block.queries)])
        for question, values in zip(block.queries, np.asarray(trials).T):
            rows.append(dict(block=block.key, qid=question.key, scores=values.tolist()))
    (output/name/'permutations.json').write_text(json.dumps(rows))
    print(name, len(rows), float(np.mean([r['scores'] for r in rows])), flush=True)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    for arg in ['--data', '--cache', '--output']:
        p.add_argument(arg, required=True, type=Path)
    args = p.parse_args()
    for name in DIALOGUES:
        evaluate(name, args.data, args.cache, args.output)
