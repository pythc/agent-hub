"""Build an offline interactive view of the reported CSV tables and fictional cases."""
import argparse
import csv
import json
from pathlib import Path


def build(folder, destination):
    data = {}
    for name in ('scores','reader','spans','intervals','counts','boundaries'):
        with (folder/(name+'.csv')).open() as f:
            data[name] = list(csv.DictReader(f))
    cases = folder/'answers.json'
    data['cases'] = json.loads(cases.read_text()) if cases.exists() else []
    blob = json.dumps(data,ensure_ascii=False,separators=(',',':')).replace('<',r'\u003c')
    html = Path(__file__).with_name('view.html').read_text()
    assert html.count('/*EXPERIMENT_DATA*/') == 1
    destination.write_text(html.replace('/*EXPERIMENT_DATA*/',blob))


if __name__=='__main__':
    p = argparse.ArgumentParser()
    p.add_argument('summary',type=Path)
    p.add_argument('html',type=Path)
    args = p.parse_args()
    build(args.summary,args.html)
