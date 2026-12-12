"""Construct independent reader contexts on synthetic data only."""
import argparse
import json
from pathlib import Path
import numpy as np
from encode import Encoder
from retrievers import TextIndex, VectorIndex

# Structured, bounded world. Keys and pin flags are attached at write time.
# Each row is (subject, field, value, pinned); no parsed test question is stored.
ROWS = [
    ('红杉工坊', '发货地', '金泉仓', False), ('红杉工坊', '退货地', '北岑仓', False),
    ('红松工坊', '发货地', '兰谷仓', False), ('红松工坊', '收款人', '柯微', False),
    ('我', '汇报语言', '葡萄牙语', True), ('我', '默认时区', '马尼拉', True),
    ('我的堂妹', '昵称', '舟舟', True), ('我的表妹', '昵称', '希希', True),
    ('溪桥周报', '审校人', '张然', False), ('溪桥月报', '撰稿人', '卫心', False),
    ('溪桥月报', '审校人', '卢笛', False), ('石桥月报', '审校人', '梁风', False),
    ('原野大会', '演讲嘉宾', '程鹿', False), ('原野大会', '签到地点', '西轩厅', False),
    ('雪原大会', '签到地点', '东竹厅', False), ('雪原大会', '主持人', '景瑞', False),
    ('林沐', '雨伞存放处', 'A-92', False), ('林木', '雨伞存放处', 'A-29', False),
    ('我的父亲', '常用出行方式', '轮渡', True), ('我的母亲', '常用出行方式', '地铁', True),
    ('青柏画展', '布展日期', '6月13日', False), ('青柏画展', '撤展日期', '6月23日', False),
    ('青柏画展', '票价', '59元', False), ('青松画展', '票价', '95元', False),
    ('晚风小学', '摄影课教室', '丙楼5室', False), ('清风小学', '摄影课教室', '丁楼7室', False),
    ('清风小学', '美术课教室', '丙楼8室', False), ('晚风小学', '羽毛球教练', '章勇', False),
    ('冬青餐厅', '主厨', '李贞', False), ('常青餐厅', '店长', '余浩', False),
    ('冬青餐厅', '店长', '苏全', False), ('冬青餐厅', '招牌菜', '梅香鱼', False),
]
TASKS = [
    ('红杉工坊的发货地在哪？', 0), ('我默认时区是什么？', 5), ('我的堂妹昵称叫什么？', 6),
    ('谁是溪桥月报的审校人？', 10), ('原野大会的演讲嘉宾是谁？', 12),
    ('林木的雨伞存放处在哪？', 17), ('青柏画展的票价是多少？', 22),
    ('清风小学的美术课教室在哪里？', 26),
    ('我要把红杉工坊买的货退回去，寄到哪个仓库？', 1),
    ('我做工作报告用哪种语言？', 4), ('家里爸爸平时靠什么交通工具出门？', 18),
    ('溪桥每个月那份报告由谁执笔？', 9), ('参加原野那场会议去哪个厅报到？', 13),
    ('青柏的展览哪天开始拆？', 21), ('在晚风小学学拍照去哪个房间？', 24),
    ('去冬青那家店吃饭，哪道菜最有名？', 31),
    ('红杉工坊的收款人是谁？', None), ('我表妹的生日是哪天？', None),
    ('溪桥周报的撰稿人是谁？', None), ('原野大会的主持人是谁？', None),
    ('林沐的背包存放在哪儿？', None), ('青松画展的撤展日期是哪天？', None),
    ('晚风小学的美术课教室在哪？', None), ('常青餐厅的主厨是谁？', None),
]


def structured(query):
    # Only exact field equality by surface mention. Never guess an ambiguous key.
    matches = [(len(s) + len(f), i) for i, (s, f, _, _) in enumerate(ROWS) if s in query and f in query]
    if not matches:
        return []
    length = max(size for size, _ in matches)
    keep = [i for size, i in matches if size == length]
    return keep if len(keep) == 1 else []


def prepare(encoder, label, docs, queries, arms):
    # One vector per short note. The tail statistics are algebraically redundant here.
    dv = encoder.embed(docs, 64)
    qv = encoder.embed(queries, 64, query=True)
    matrix = np.concatenate([dv[x] for x in docs])
    assert len(matrix) == len(docs)
    methods = {}
    for arm in arms:
        if arm in ('recent', 'bm25', 'literal'):
            index = TextIndex(docs, arm)
            methods[arm] = [index.search(q, 5) for q in queries]
        elif arm in ('cosine', 'erase', 'shared'):
            index = VectorIndex(matrix, np.ones(len(docs), dtype=int), arm)
            methods[arm] = [index.search(qv[q][0], 5) for q in queries]
        elif arm == 'full':
            methods[arm] = [list(range(len(docs))) for _ in queries]
        elif arm == 'pinned' and label == 'collision':
            methods[arm] = [[i for i, row in enumerate(ROWS) if row[3]] for _ in queries]
        elif arm == 'field' and label == 'collision':
            methods[arm] = [structured(q) for q in queries]
        else:
            raise ValueError(arm)
    return dict(name=label, docs=docs, queries=queries, selections=methods)


if __name__ == '__main__':
    p = argparse.ArgumentParser()
    p.add_argument('--model', required=True)
    p.add_argument('--device', default='cpu')
    p.add_argument('--out', type=Path, required=True)
    args = p.parse_args()
    args.out.mkdir(exist_ok=True, parents=True)
    encoder = Encoder(args.model, args.device)
    old = json.loads(Path(__file__).with_name('diagnostic.json').read_text())
    docs = [f'{s}的{f}是{v}。' for s, f, v, _ in ROWS]
    labels = [dict(text=t, source=i, expected=ROWS[i][2] if i is not None else None,
                   kind=['原词或编号', '换种说法', '相近但无答案'][j // 8])
              for j, (t, i) in enumerate(TASKS)]
    arms = ['recent', 'literal', 'bm25', 'cosine', 'erase', 'shared', 'full']
    data = [prepare(encoder, 'diagnostic', old['facts'], [q['text'] for q in old['questions']], arms),
            prepare(encoder, 'collision', docs, [q[0] for q in TASKS], arms + ['pinned', 'field'])]
    (args.out / 'inputs.json').write_text(json.dumps(data, ensure_ascii=False))
    (args.out / 'labels.json').write_text(json.dumps(dict(diagnostic=old['questions'], collision=labels),
                                                     ensure_ascii=False))
