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


def records(folder, count_failures=False):
    inputs = json.loads((folder/'inputs.json').read_text())
    labels = json.loads((folder/'labels.json').read_text())
    rows = [json.loads(s) for s in (folder/'responses.jsonl').read_text().splitlines()]
    index = {r['key']:r for r in rows}
    # Optional runner log. A later success must not hide an earlier missed job.
    first_missed = None
    unresolved = set()
    log = folder/'reader.log'
    if log.exists():
        log_text = log.read_text()
        section = log_text.split('{ completed:',1)[0]
        if count_failures:
            last = log_text.rsplit('\npending ',1)[-1]
            unresolved = set(re.findall(r'^incomplete (\S+)',last,re.MULTILINE))
            end = re.search(r'\{ completed: (\d+), failed: (\d+) \}\s*$',last)
            if (not end or tuple(map(int,end.groups())) != (len(index),len(unresolved))
                    or unresolved.intersection(index)):
                raise ValueError('no matching final report')
        first_missed = set(re.findall(r'^incomplete (\S+)',section,re.MULTILINE))
        if not first_missed.issubset(set(index) | unresolved):
            raise ValueError('unresolved initial failures')
        match = re.search(r'^pending (\d+)',section,re.MULTILINE)
        if not match or int(match[1]) != len(rows) + len(unresolved):
            raise ValueError('inconsistent first run')
    if len(index) != len(rows) or len({r['runId'] for r in rows}) != 1:
        raise ValueError('invalid reader log')
    for task in inputs:
        dataset = task['name']
        for i, q in enumerate(task['queries']):
            y = labels[dataset][i]
            assert q == y['text']
            refs = y.get('sources', [] if y.get('source') is None else [y['source']])
            for method in [*task['selections'], 'agent']:
                key = f'{dataset}/{i}/{method}'
                if key in unresolved:
                    unresolved.remove(key)
                    yield dict(dataset=dataset,idx=i,method=method,kind=y['kind'],question=q,
                               expected=y['expected'],answer=None,correct=False,failed=True,
                               has_evidence=False if refs else None,evidence=refs,selected=[],
                               count=None,initial_miss=True,calls=0,ms=None,retries=0,bytes=None,
                               invalid_plan=0,model=rows[0]['modelId'])
                    continue
                r = index.pop(key)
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
                           expected=y['expected'], answer=r['output'], correct=correct, failed=False,
                           has_evidence=hits, evidence=refs, selected=r['ids'], count=len(r['ids']),
                           initial_miss=None if first_missed is None else r['key'] in first_missed,
                           calls=r['calls'], ms=r['ms'], retries=r['retries'], bytes=r['bytes'],
                           invalid_plan=int(None in r['probes']), model=r['modelId'])
    if index or unresolved:
        raise ValueError('unmatched results')


def summarize_reader(folders, out, count_failures=False):
    out.mkdir(exist_ok=True, parents=True)
    collected = [r for f in folders for r in records(f,count_failures)]
    (out/'answers.json').write_text(json.dumps(collected,ensure_ascii=False,indent=1))
    table = defaultdict(list)
    for r in collected:
        for kind in (r['kind'], 'all'):
            table[r['dataset'], r['method'], kind].append(r)
    rows = []
    for (name, method, kind), cases in sorted(table.items()):
        positives = [x for x in cases if x['expected'] is not None]
        tracked = all(x['initial_miss'] is not None for x in cases)
        valid = [x for x in cases if not x['failed']]
        rows.append(dict(dataset=name,method=method,kind=kind,n=len(cases),
                         failed=len(cases)-len(valid),
                         initial_misses=sum(x['initial_miss'] for x in cases) if tracked else '',
                         initial_correct=sum(x['correct'] and not x['initial_miss']
                                             for x in cases) if tracked else '',
                         correct=sum(x['correct'] for x in cases), answerable=len(positives),
                         all_support=sum(x['has_evidence'] for x in positives),
                         grounded_correct=sum(x['correct'] and x['has_evidence'] for x in positives),
                         calls=sum(x['calls'] for x in cases),retries=sum(x['retries'] for x in cases),
                         invalid_plan=sum(x['invalid_plan'] for x in cases),
                         avg_count=round(mean(x['count'] for x in valid),3) if valid else '',
                         mean_input_bytes=round(mean(x['bytes'] for x in valid),1) if valid else '',
                         median_ms=median(x['ms'] for x in valid) if valid else ''))
    csv_file(out/'reader.csv', rows)
    print(len(collected), 'conditions,',sum(r['failed'] for r in collected),'unresolved,',
          sum(r['calls'] for r in collected), 'completed model steps')


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--out',type=Path,required=True)
    p.add_argument('--count-failures',action='store_true',help='score logged final failures as wrong')
    p.add_argument('folders',type=Path,nargs='+')
    args = p.parse_args()
    summarize_reader(args.folders,args.out,args.count_failures)
