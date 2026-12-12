"""Fictional matched pairs of adjacent vs separated evidence. No query labels in the index."""
import argparse
import json
from pathlib import Path
from random import Random

import numpy as np
from encode import Encoder
from retrievers import TurnIndex


def trial():
    names = '青溪画展 白鹭书展 紫藤市集 冬阳音乐会 南星交流会 江湾庙会 蓝湖画展 青藤书展 白鹿市集 春阳音乐会 北星交流会 海湾庙会'.split()
    rng = Random(61637)
    codes = iter(rng.sample(range(10000,100000),len(names)*3))
    sessions, labels, distant = [], [], {}
    for i, name in enumerate(names):
        near, far = ('复核','退回') if i % 2 else ('退回','复核')
        first, local, remote = next(codes), next(codes), next(codes)
        sessions.append(['出纳：接着看下个活动。', f'会计：{name}的签收编号为{first}。',
                         f'出纳：这批材料的{near}编号为{local}。', '会计：按上面说的存档。'])
        distant[i] = ['会计：今天的工作都完成了吗？',f'出纳：{name}的{far}编号为{remote}。',
                      '会计：我会单独记录。']
        for kind, key, value in [('同段两证据',near,local),('跨会话两证据',far,remote)]:
            labels.append(dict(text=f'按顺序给出{name}的签收编号和{key}编号。',kind=kind,
                               expected=fr'{first}[\s\S]*{value}',sources=[4*i+1,4*i+2]))
    order = rng.sample(range(len(names)),len(names))
    for j, i in enumerate(order):
        labels[2*i+1]['sources'][1] = len(names)*4 + j*3 + 1
        sessions.append(distant[i])
    return sessions, labels


def create(model, device, directory):
    sessions, labels = trial()
    turns = [t for s in sessions for t in s]
    starts = tuple(np.cumsum([0]+list(map(len,sessions[:-1]))).tolist())
    queries = [q['text'] for q in labels]
    encoder = Encoder(model,device)
    dv, qv = encoder.embed(turns,64), encoder.embed(queries,64,query=True)
    x = np.concatenate([dv[t] for t in turns])
    assert len(x) == len(turns)
    selections = {}
    for arm in ('turn','smooth','volume','defer','semantic'):
        idx = TurnIndex(x,[1]*len(x),starts,arm)
        selections[arm] = [idx.search(qv[t][0],5) for t in queries]
    selections['full'] = [list(range(len(turns))) for _ in queries]
    notes = [f'会话{i+1}第{j+1}条 {t}' for i,s in enumerate(sessions) for j,t in enumerate(s)]
    record = [dict(name='pairs',docs=notes,queries=queries,selections=selections)]
    directory.mkdir(exist_ok=True,parents=True)
    (directory/'inputs.json').write_text(json.dumps(record,ensure_ascii=False))
    (directory/'labels.json').write_text(json.dumps({'pairs':labels},ensure_ascii=False))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--model',required=True)
    p.add_argument('--device',default='cpu')
    p.add_argument('--out',type=Path,required=True)
    a = p.parse_args()
    create(a.model,a.device,a.out)
