"""Post-hoc Chinese conversation stress test. Entirely fictional, not a benchmark release."""
import argparse
import json
from pathlib import Path
import numpy as np
from encode import Encoder
from retrievers import TurnIndex, VectorIndex

# Topic, meeting room, abbreviation-free handoff, reader task, exact fragment.
SCENES = [
    ('浮光书展','晚晴厅','入口最后定在南三门。','访客最后走哪个入口？','南三门'),
    ('晨星画展','白果厅','最后从西一门进场，那里人少。','观众最后从哪扇门进场？','西一门'),
    ('松涛音乐会','竹叶厅','联络人定了，是常欣。','谁负责联络？','常欣'),
    ('明川合唱节','兰月厅','联络事宜最后由施文负责。','最后的联络人是谁？','施文'),
    ('石巷市集','曲水厅','撤场后的材料统一送到枣林仓。','撤场后材料送到哪个仓？','枣林仓'),
    ('小河庙会','映柳厅','结束之后的物料运回芦苇仓。','结束后物料运回哪个仓？','芦苇仓'),
    ('铃木读书会','兰舟厅','本次纪念品选的是冰箱贴。','办活动准备了哪种纪念品？','冰箱贴'),
    ('夏至诗歌会','微澜厅','纪念品已经选好，发手账本。','最终选了哪种纪念品？','手账本'),
]


def create(model, device, directory):
    turns, notes, sources = [], [], []
    for i, (subject, room, answer, _, _) in enumerate(SCENES):
        lines = ['主办人：进入下个议题。', f'主办人：{subject}的筹备会在{room}召开。还有哪件事定了？',
                 '秘书：' + answer, '主办人：好，发给执行组。']
        if i % 3 == 0:
            lines.insert(0, '秘书：其他事项另约时间。')
        if i % 2:
            lines.append('秘书：收到。')
        sources.append((len(turns), len(turns) + lines.index('秘书：' + answer)))
        turns.extend(lines)
        notes.extend(f'会话{i+1}第{j+1}条 {text}' for j, text in enumerate(lines))
    labels = []
    for (subject, room, _, question, value), (_, row) in zip(SCENES, sources):
        for kind, prompt, expected, support in [
            ('独立句', '筹备会在哪里开？', room, [row - 1]),
            ('跨轮指代', question, value, [row - 1, row]),
            ('相近但无答案','活动从几点开始？', None, []),
        ]:
            labels.append(dict(kind=kind, text=subject + '，' + prompt, expected=expected, sources=support))
    queries = [q['text'] for q in labels]
    encoder = Encoder(model, device)
    dv, qv = encoder.embed(turns, 64), encoder.embed(queries, 64, query=True)
    x = np.concatenate([dv[t] for t in turns])
    assert len(x) == len(turns)
    lengths = np.ones(len(turns), dtype=int)
    starts = tuple(i for i, _ in sources)
    selections = {'full': [list(range(len(turns))) for _ in queries]}
    for arm in ('cosine', 'fixed', 'smooth', 'bridge'):
        idx = (VectorIndex(x, lengths, arm) if arm == 'cosine' else
               TurnIndex(x, lengths, starts, arm))
        selections[arm] = [idx.search(qv[t][0], 5) for t in queries]
    record = [dict(name='dialogue', docs=notes, queries=queries, selections=selections)]
    directory.mkdir(exist_ok=True, parents=True)
    (directory / 'inputs.json').write_text(json.dumps(record, ensure_ascii=False))
    (directory / 'labels.json').write_text(json.dumps({'dialogue':labels}, ensure_ascii=False))


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--model', required=True)
    p.add_argument('--device', default='cpu')
    p.add_argument('--out', type=Path, required=True)
    a = p.parse_args()
    create(a.model, a.device, a.out)
