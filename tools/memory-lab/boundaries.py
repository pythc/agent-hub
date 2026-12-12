"""Post-hoc interventions on session boundaries. Scores retrieval only, not QA."""
import argparse
import json
from pathlib import Path
import numpy as np
from encode import Encoder
from pairs import trial
from retrievers import TurnIndex
from summarize import csv_file


def replay(encoder, cases, out):
    sessions, labels = trial()
    texts = [t for s in sessions for t in s]
    questions = [q['text'] for q in labels]
    source = json.loads((cases/'inputs.json').read_text())[0]
    assert source['name']=='pairs' and source['queries']==questions
    assert [note.split(' ',1)[1] for note in source['docs']]==texts
    doc = encoder.embed(texts,64)
    query = encoder.embed(questions,64,query=True)
    vectors = np.concatenate([doc[t] for t in texts])
    starts = tuple(np.cumsum([0]+list(map(len,sessions[:-1]))).tolist())
    lengths = [1]*len(vectors)
    # No text changes. Split each session into two at the same fractional position.
    # Reversing the paths separately is a negative control for undirected methods.
    cuts = tuple(sorted(set(starts) | {i+len(s)//2 for i,s in zip(starts,sessions)}))
    ids = np.arange(len(texts))
    reverse = np.concatenate([ids[i:i+len(s)][::-1] for i,s in zip(starts,sessions)])
    rows = []
    for name, order, groups in [('original',ids,starts),('bisect',ids,cuts),('reverse',reverse,starts)]:
        for method in ('turn','smooth','defer','volume','semantic'):
            index = TurnIndex(vectors[order],lengths,groups,method)
            results = [order[index.search(query[q][0],5)].tolist() for q in questions]
            if name == 'original' and results != source['selections'][method]:
                raise ValueError('original candidate replay failed')
            for kind in sorted(set(r['kind'] for r in labels)):
                hits = [int(set(q['sources']).issubset(result))
                        for q,result in zip(labels,results) if q['kind']==kind]
                rows.append(dict(setting=name,method=method,kind=kind,n=len(hits),
                                 complete=sum(hits),mask=''.join(map(str,hits))))
    out.mkdir(exist_ok=True,parents=True)
    csv_file(out/'boundaries.csv',rows)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--model',required=True)
    p.add_argument('--device',default='cpu')
    p.add_argument('--cases',type=Path,required=True)
    p.add_argument('--out',type=Path,required=True)
    a = p.parse_args()
    replay(Encoder(a.model,a.device),a.cases,a.out)
