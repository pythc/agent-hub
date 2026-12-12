"""Score synthetic output after all model calls are complete. Fail closed on gaps."""
import argparse
import json
import re
from collections import defaultdict
from pathlib import Path
from statistics import mean, median
from summarize import csv_file


def judge(expected, output):
    if expected is None:
        return re.sub(r'[\s。，.,！!]+', '', output) == '不知道'
    return bool(re.search(expected, output, re.IGNORECASE))


def records(folder):
    inputs = json.loads((folder/'inputs.json').read_text())
    labels = json.loads((folder/'labels.json').read_text())
    rows = [json.loads(s) for s in (folder/'responses.jsonl').read_text().splitlines()]
    index = {r['key']:r for r in rows}
    if len(index) != len(rows) or len({r['runId'] for r in rows}) != 1:
        raise ValueError('invalid reader log')
    for task in inputs:
        dataset = task['name']
        for i, q in enumerate(task['queries']):
            y = labels[dataset][i]
            assert q == y['text']
            refs = y.get('sources', [] if y.get('source') is None else [y['source']])
            for method in [*task['selections'], 'agent']:
                r = index.pop(f'{dataset}/{i}/{method}')
                if method != 'agent':
                    assert r['ids'] == task['selections'][method][i]
                else:
                    ids = []
                    for probe in r['probes']:
                        if not probe:
                            break
                        for j, note in enumerate(task['docs']):
                            if len(ids) == 5:
                                break
                            if j not in ids and any(t in note.lower() for t in probe):
                                ids.append(j)
                    assert ids == r['ids']
                assert len(set(r['ids'])) == len(r['ids'])
                assert r['calls'] == 1 + len(r['probes'])
                hits = set(refs).issubset(r['ids']) if refs else None
                correct = judge(y['expected'], r['output'])
                yield dict(dataset=dataset, idx=i, method=method, kind=y['kind'], question=q,
                           expected=y['expected'], answer=r['output'], correct=correct,
                           has_evidence=hits, evidence=refs, selected=r['ids'], count=len(r['ids']),
                           calls=r['calls'], ms=r['ms'], retries=r['retries'], bytes=r['bytes'],
                           invalid_plan=int(None in r['probes']), model=r['modelId'])
    if index:
        raise ValueError('unmatched results')


def summarize_reader(folders, out):
    out.mkdir(exist_ok=True, parents=True)
    collected = [r for f in folders for r in records(f)]
    (out/'answers.json').write_text(json.dumps(collected,ensure_ascii=False,indent=1))
    table = defaultdict(list)
    for r in collected:
        for kind in (r['kind'], 'all'):
            table[r['dataset'], r['method'], kind].append(r)
    rows = []
    for (name, method, kind), cases in sorted(table.items()):
        positives = [x for x in cases if x['expected'] is not None]
        rows.append(dict(dataset=name,method=method,kind=kind,n=len(cases),
                         correct=sum(x['correct'] for x in cases), answerable=len(positives),
                         all_support=sum(x['has_evidence'] for x in positives),
                         grounded_correct=sum(x['correct'] and x['has_evidence'] for x in positives),
                         calls=sum(x['calls'] for x in cases),retries=sum(x['retries'] for x in cases),
                         invalid_plan=sum(x['invalid_plan'] for x in cases),
                         avg_count=round(mean(x['count'] for x in cases),3),
                         mean_input_bytes=round(mean(x['bytes'] for x in cases),1),
                         median_ms=median(x['ms'] for x in cases)))
    csv_file(out/'reader.csv', rows)
    print(len(collected), 'responses,', sum(r['calls'] for r in collected), 'completed model steps')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('folders',type=Path,nargs='+')
    args = p.parse_args()
    summarize_reader(args.folders,args.out)
