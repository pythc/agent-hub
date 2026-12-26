"""Match reading operations, then choose a relevant contrasting technique. No source priors."""

from __future__ import annotations

import re
from dataclasses import dataclass


@dataclass(frozen=True)
class Task:
    name: str
    request: str
    layouts: str
    evidence: str
    test: str
    detail: str = ""


# Query terms describe the reader's need. Evidence is sought in each case's actual
# observations and data requirements, never in its cautions or suggested adaptations.
_TASKS = (
    Task(
        "配对变化",
        "配对|重复测量|两次测量|两次观测|基线.{0,10}最后一天|两个时点|同一人前后|同一参与者前后|自身对照|干预前后|前后差异|前后测|前后变化|个体变化|基线到|随访|paired|within subjects?|within participant|before and after|after minus before|post minus pre|pre post|baseline [(][^()]{1,36}[)] to|baseline [(][^()]{1,36}[)] vs[.]? day|baseline vs[.]? day|baseline versus follow up|baseline to|matched pairs?|before vs[.]? after|pre and post",
        "paired scatter",
        "两次测量|同一对象|受试者编号|同一参与者|前后值|等值线",
        "追踪同一个体的起点、终点和差值。突出总体后，反向个体还能辨认吗？",
        "总体趋势|个体线|单项曲线|差值分布|受试者级",
    ),
    Task(
        "个体与汇总",
        "代表大|代表多数|代表性|平均变化|个体差异|个体轨迹|个体线|异质性|heterogeneity|individual trajectories|individual change|group mean|typical participant|mask variation",
        "paired band box",
        "总体趋势|单项曲线|前后值|受试者级|逐个样本|组内观测",
        "对比原始个体与总趋势，能否找出与平均方向不一致的样本？",
    ),
    Task(
        "独立组分布",
        "原始点|蜂群图|个体散点|组间差异|个体分布|分布(?!式).{0,5}重[叠合]|重叠.{0,5}分布|分布差异|组.{0,4}分布|独立样本|独立组|组内分布|分布比较|分布对比|样本分布|unpaired|independent groups?|independent samples?|distributions?|raw samples?|raw observations?|raincloud|beeswarm|strip plot|violin plots?|boxplots?",
        "box density hist",
        "各独立组|逐个样本|半密度|原始点|组内观测|组间分布|不同分布|两个分布|样本点|比较两个分布",
        "能否同时读出组中心、共同范围和离群点？密度轮廓可靠性取决于样本量。",
        "抽样分布|分布按行列|逐条件结果|共用分箱",
    ),
    Task(
        "时序峰谷",
        "逐年|历年|每年|多年趋势|随时间|年度变化|历年变化|yearly|annual trend|over the years|annual emissions|逐小时|时段|小时.{0,5}曲线|每小时|一天中|高峰|日内|时间序列|工作日|分时|早晚峰|峰值时|峰值位置|时刻|周期性|用量峰|通勤|时间轴|hourly|hour of day|time of day|diurnal|over time|daily cycle|daily profile|time series|peaks?|weekday[s]?|rush hour",
        "se grid band",
        "小时轴|同一时钟|时间戳|分钟刻度|时间轴|时间刻度|高峰|自然日|同一时间范围|长时序|按小时",
        "沿同一时刻比较各条件的高低，再沿序列找峰谷。比较峰时，缩至成稿宽度后能直接读出相差几个时间单位吗？比较幅度时核对量程。",
        "共用.{0,8}纵轴|共同的纵轴|同一时间位置",
    ),
    Task(
        "成本与性能",
        "推理开销|速度和精度|精度和速度|准确率与延迟|延迟和准确率|推理延迟|inference latency|accuracy and latency|latency and accuracy|计算量|计算预算|计算开销|算力|浮点|模型选型|预算|权衡|取舍|性价比|非支配|帕累托|前沿|精度与速度|速度与精度|g?flops?|compute|model selection|pareto|trade ?offs?|budget|frontier|cost vs|latency vs accuracy|accuracy vs",
        "frontier bubble iso",
        "成本|算力|预算|计算量|参数量|耗时|模型大小|训练代价|吞吐|推断速度|计算边界|质量门槛|包络",
        "先核实有效和排除数量，再核对预算边界、未选点和最优候选。问清横轴计量的是耗时、算力还是参数量。",
        "点.{0,8}标名|图内.{0,6}模型名|名称就近|全部试验",
    ),
    Task(
        "近重合与残差",
        "曲线.{0,6}重合|曲线.{0,6}接近|曲线.{0,6}差异|曲线.{0,6}重叠|近重合|差值面板|逐点差|残差图|差异曲线|overlapping curves?|overlapping lines?|nearly identical curves|residual panel|pointwise difference",
        "delta se band",
        "逐点差异|曲线几乎重合|差值图|额外时间|纵向距离|局部垂直距离",
        "先找交叉位置，再读有符号差值。零线、测量位置和误差必须对应。",
    ),
    Task(
        "尾部与分位数",
        "尾部|长尾|分位数|尾延迟|尾时延|分位点延迟|尾端|cdf|ecdf|p9[59](?:[.]9)?|tail latency|percentiles?|long tail",
        "cdf hist",
        "尾部|尾延迟|累计分布|分位|长尾|百分比方框|尾端",
        "检查阈值两侧样本比例、尾部截断和事件方向。",
    ),
    Task(
        "区间与估计",
        "置信区间|标准误|standard errors?|[0-9]{1,2}[%] *cis?|区间估计|误差棒|森林图|预测区间|区间宽度|不确定性|prediction intervals?|confidence intervals?|uncertainty|error bars?|forest plot",
        "range band box",
        "区间|置信|不确定性|宽度|覆盖率|估计",
        "沿同一参照读中心与区间端点，核实区间定义和样本层级。",
    ),
    Task(
        "参数扫描与条件对照",
        "参数扫描|扫参|超参数敏感性|超参数网格|hyperparameter sweeps?|parameter sweeps?|sensitivity to hyperparameters",
        "grid se table heat frontier",
        "网络深度|改变深度|深度和宽度|参数扫描|参数敏感性|超参数网格|超参数落在",
        "先在同一设置下比较方法，再沿参数方向检查排序、并列或反转。离散档位是否被误读为连续估计？",
    ),
    Task(
        "结构与路径",
        "架构图|系统架构|框架图|数据流|流程图|模块关系|方法概览|工作流程|pipeline|architecture|workflow",
        "flow",
        "流程|路径|系统|模块|组件|箭头|输入|处理|并行|阶段",
        "沿箭头走通一次数据路径，检查分支、复用和反馈方向。",
    ),
)


def _pattern(s):
    # ASCII term boundaries without requiring spaces between Chinese and English.
    return re.compile(
        "|".join(
            f"(?<![a-z0-9])(?:{k})(?![a-z0-9])" if k.isascii() else k
            for k in s.split("|")
            if k
        ),
        re.IGNORECASE,
    )


def _words(s):
    return re.sub(r"[-‐‑–_/ ]+", " ", s.lower())


_PATTERNS = [_pattern(t.request) for t in _TASKS]


def intent(q):
    text = _words(q)
    tasks = [t for t, p in zip(_TASKS, _PATTERNS) if p.search(text)]
    # A setting alone can describe a method diagram. Look for measured variation.
    sweep = "参数扫描与条件对照"
    if (
        not any(t.name == sweep for t in tasks)
        and re.search(
            r"网络深度|网络层数|模型深度|注意力头数|不同层数|不同深度|"
            r"\b(?:(?:network|model) depths?|attention heads?|head counts?|number of layers)\b",
            text,
        )
        and re.search(
            r"错误率|准确率|性能|精度|得分|困惑度|同一指标|"
            r"\b(?:error rates?|error|accuracy|perplexity|performance|scores?|bleu|ppl)\b",
            text,
        )
        and re.search(
            r"比较|不同|变化|对比|对照|影响|逐层|随|"
            r"\b(?:across|vary|varying|sweep|compare|comparison|versus|vs|different)\b",
            text,
        )
    ):
        tasks.append(next(t for t in _TASKS if t.name == sweep))
    # Latency and accuracy can be separated by dataset, hardware or metric names.
    # Mere use of the word "accuracy" does not make a time course a cost trade-off.
    if (
        not any(t.name == "成本与性能" for t in tasks)
        and re.search(
            r"\b(?:latency|runtime|flops|throughput|compute cost)\b|时延|延迟|吞吐量",
            text,
        )
        and re.search(
            r"\b(?:accuracy|precision|f1 score|top [15]|quality|bleu|map score)\b|准确率|精度|正确率",
            text,
        )
        and re.search(
            r"\b(?:vs[.]?|versus|compare|trade off|backbones?|models?|architectures?|throughput|benchmark|inference)\b|权衡|模型|网络|性能|选型",
            text,
        )
    ):
        tasks.append(next(t for t in _TASKS if t.name == "成本与性能"))
    # One subject or unit can also have a time series or two attributes.
    # A shared subject alone is not evidence of a repeat-measures design.
    if (
        not any(t.name in ("时序峰谷", "成本与性能", "配对变化") for t in tasks)
        and re.search(
            r"受试者|同一对象|同一个人|同一批人|同一批参与者|同一组参与者|同一名参与者|同一位参与者",
            text,
        )
        and re.search(
            r"两种条件|两个条件|前后|之前.{0,14}之后|起点.{0,6}终点|基线|末次|终点|差值|同一.{0,4}两",
            text,
        )
    ):
        tasks = [t for t in _TASKS if t.name == "配对变化"] + tasks
    if re.search(
        r"非配对|不配对|独立样本|非同一批|未配对|unpaired|independent groups|independent samples|different participants|not paired|not matched",
        text,
    ):
        tasks = [t for t in tasks if t.name != "配对变化"]
    if any(t.name == "配对变化" for t in tasks) and not re.search(
        "独立组|独立样本|independent", text
    ):
        tasks = [t for t in tasks if t.name != "独立组分布"]
    if any(t.name == "近重合与残差" for t in tasks):
        tasks = [t for t in tasks if t.name != "独立组分布"]
    return tasks


# Cross-language visual requirements. A broad family such as "time series"
# cannot decide which layout is useful for an hourly peak versus a long drift.
_NEEDS = [
    (
        "等效果比较",
        "等算力|等成本|同等效果|等效果|同样的预算|节省多少算力|节省多少成本|同等算力|固定成本|iso cost|iso accuracy|same accuracy|equal compute",
        "同等算力|同一分数|相同准确率|水平线上读横向",
    ),
    (
        "小时与周期",
        "一天中|小时|时段|通勤|日内|早晚峰|工作日|时间段|高峰|周期|daily|cycle|hourly|hour of day|time of day|weekday|diurnal|rush hour|peaks?",
        "小时轴|同一时钟|自然日|按小时|每小时|高峰.{1,8}同步",
    ),
    (
        "时刻对齐",
        "时间轴|同一时刻|同步|时间序列|时段|高峰|共轴|逐时|aligned|time series|hourly|peaks?",
        "时间轴|分钟刻度|时间戳|小时轴|时间刻度|同一时钟",
    ),
    (
        "个体与平均",
        "平均|个体|多数|异质性|代表|individual|group mean|heterogeneity|average|typical",
        "总体趋势|单项曲线|个体轨迹|变化分布|受试者级|组内观测|逐个样本",
    ),
    (
        "组内散布",
        "组间|组内|不同组|独立组|样本分布|个体分布|重叠|离群|independent|overlap|distributions?|raw samples?|outliers?",
        "半密度|逐个样本|原始点|个体观测|样本点|组内观测",
    ),
    (
        "同一对象",
        "基线|前后|受试|同一对象|两次测量|配对|paired|before|baseline|matched pairs?",
        "受试者编号|两次测量|前后值|同一对象的两次",
    ),
    (
        "候选与边界",
        "前沿|帕累托|非支配|预算|模型选型|计算量|算力|pareto|frontier|budget|g?flops?|compute",
        "沿黑色包络|勾出边界|资源前沿|突出.{0,6}边界|达到边界|所有试验放淡|精确数字可另列",
    ),
    (
        "速度约束",
        "吞吐|延迟|耗时|时延|速度|latency|throughput|speed|runtime",
        "吞吐|耗时|推断速度|推理速度|时延",
    ),
    (
        "未选样本作背景",
        "算力|预算|所有点|背景点|未选|全景|候选|密集|compute|g?flops?|context|all points|frontier|budget",
        "放淡|保留未选|全部试验|弱化背景",
    ),
    (
        "查找名称",
        "就近|标注|标签|选型|哪些|候选|labels?|names?|selection",
        "名称就近|直接标注|直标|模型名",
    ),
    (
        "阈值和分位",
        "尾部|阈值|尾延迟|p99|tail latency|tails?|percentiles?",
        "尾部|长尾|同分位",
    ),
]
_NEEDS = [(name, _pattern(req), re.compile(e)) for name, req, e in _NEEDS]


def needs(q):
    return [(name, pattern) for name, p, pattern in _NEEDS if p.search(_words(q))]


def affinity(entry, tasks, cues):
    # The score is bounded per operation. Long tag lists cannot win by repetition.
    evidence = " ".join(entry[k] for k in ("topic", "fit", "observe", "borrow"))
    layout = entry["recipe"]
    direct = []
    supplemental = []
    for t in tasks:
        if (
            t.name == "配对变化"
            and layout == "scatter"
            and re.search("嵌入|投影", evidence)
        ):
            continue
        if layout in t.layouts.split() and re.search(t.evidence, evidence):
            direct.append(t)
        elif t.detail and re.search(t.detail, evidence):
            supplemental.append(t)
    if not (direct or supplemental):
        return 0, [], None, []
    priority = direct or supplemental
    score = (22 if direct else 10) + 6 * max(0, len(direct) - 1)
    if tasks[0] in direct:
        score += 5
    if supplemental and direct:
        score += 3
    signals = [name for name, pattern in cues if pattern.search(evidence)]
    specific = sum(min(len(set(re.findall(t.evidence, evidence))), 3) for t in direct)
    score += min(18, 10 * len(signals)) + min(6, 2 * specific)
    if "等效果比较" in signals:
        score += 20
    return score, [t.name for t in direct + supplemental], priority[0].test, signals


def choose(ranked, tasks):
    """Re-rank a single contrast slot within a sufficiently relevant pool."""
    if len(ranked) < 2 or not tasks:
        return ranked
    score, first = ranked[0]
    if not first["reading_tasks"] or first["use"] == "警示案例":
        return ranked
    candidates = []
    for i, (s, item) in enumerate(ranked[1:], 1):
        if (
            s < max(17, score * 0.39)
            or item["use"] == "警示案例"
            or not item["reading_tasks"]
        ):
            continue
        if not (set(item["reading_tasks"]) & set(first["reading_tasks"])):
            continue
        other_source = item["source"] != first["source"]
        new_layout = item["recipe"] != first["recipe"]
        new_job = bool(set(item["reading_tasks"]) - set(first["reading_tasks"]))
        a = set(first.get("methods", []))
        b = set(item.get("methods", []))
        contrast = bool(b - a)
        # A closer functional alternative can come from a different scientific area.
        bonus = (
            6 * other_source
            + 4 * new_layout
            + 6 * new_job
            + 8 * contrast
            + 5 * bool(set(item["signals"]) - set(first["signals"]))
            + 4 * bool(set(item["signals"]) & set(first["signals"]))
            + 3 * (item["area"] != first["area"])
        )
        if not (new_layout or new_job or contrast):
            continue
        candidates.append((0.65 * s + bonus, -i))
    if candidates:
        _, neg = max(candidates)
        pair = ranked.pop(-neg)
        second = pair[1]
        first["role"] = "主构图候选"
        second["role"] = "对照手法"
        ranked.insert(1, pair)
    return ranked


# Separate indexed observations from possible adaptations. A suggestion is not proof of what a paper shows.
_METHODS = {
    "等值线与偏离方向": r"等值线|对角线",
    "区分日周期": r"小时轴|自然日",
    "个体点": r"样本点|原始点|逐个样本|原始散点|每个参与者|组内观测|个体观测",
    "共同参照": r"参照线|基准线|水平参照|零线|参考线|参考横线|等值线|对角线",
    "分布轮廓": r"半密度|小提琴|分布按行列|密度曲线|面积上|密度图",
    "个体连线": r"按对象连接|同一对象|细线保留|个体轨迹|单项曲线",
    "突出汇总": r"总体趋势|粗线|大标记|浅蓝细线|粗点",
    "同域对齐": r"小时轴|时间戳|时间轴|小时刻度|分钟刻度|时间刻度|横坐标|上下对齐|同一时钟|纵轴范围|同样的分箱|固定行序|共用行序",
    "紧凑分面": r"纵向分面|横带|窄列|按行列|多行|横排|竖读|列对应|分列分行",
    "原值与差值": r"差值分布|变化分布|差值图|逐点差异",
    "弱化背景": r"放淡|淡线|浅蓝|灰色|保留未选|保留全部",
    "边界与候选": r"边界|前沿|包络|等效果|最优位置",
    "系列区分": r"点形|线型|虚线|形状|实线|标记区分|图例|点序",
    "行顶部的系列名": r"(?:名称|系列名).{0,5}行顶",
    "就近标名": r"直标|就近|直接标|标名|点名",
    "图表联读": r"小表|附表|短表|表格|精确数字",
    "多种成本": r"分别取|两种成本|两种资源|三个资源|两个规模因素",
    "上下文与细节": r"局部|放大|裁片|总览|整体和|单列|细节",
}


def methods(entry):
    text = entry["observe"]
    return [k for k, v in _METHODS.items() if re.search(v, text)]


def explain(first, second):
    extra = [v for v in second["methods"] if v not in first["methods"]]
    return "、".join(extra[:2]) or second["observe"]
