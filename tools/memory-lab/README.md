# Roppo 独立检索实验

这是一个独立运行的研究目录。主程序、用户数据和本机服务均不依赖它。实验只对已可见的历史快照排序，不执行跨群授权、删除或长期记忆写入。实验目录里没有接入任何产品流量。

[实验结果](RESULTS.md) · [分阶段问题与公式](PROTOCOL.md) · [文件来源和校验值](sources.json) · [汇总表](results/)

## 每个方法各自检索

所有方法独立读取同一题的整个可见集合。没有词法与向量分数相加、排名融合、多路召回、候选重排、按题选方法或失败后改用别的检索器。复用的只有原文、同一编码器产生的单元向量和无标签统计量。单个方法内部可以多步选择。各次实验之间不传递候选。答案、问题类别和人工证据仅用于评分或分层。相同分数按原输入顺序打破平局。

| 代码 | 实现与用途 |
| --- | --- |
| `recent` | 末尾 k 条。按输入记录顺序，仅作有序数据对照。合成短句的排列没有现实时间含义。 |
| `literal`、`bm25` | 两个独立倒排索引。前者数不重复的重叠词，后者使用 k1=1.2、b=0.75。中文按双字切分，零匹配时不凑数。 |
| `cosine` | 对文档各块取最大余弦。所有密集检索使用相同语言对应的 BGE-small-v1.5。 |
| `tail1`、`tail3` | 在全集里分别对第一名或前三名块的名次计算随机排列尾概率，按尝试次数修正。仅一块时与普通余弦等价。 |
| `erase`、`shared` | 每次从完整剩余池检索。前者移除已选方向，后者移除与最相似剩余记录共享的方向。 |
| `turn`、`pair`、`fixed` | 单句各块归一化均值、当前与前一句、固定衰减 1/2 的历史状态。每条只存一个向量。 |
| `carry`、`placebo` | 分别按前一句相对更早发言的相似度名次、固定随机序列决定历史衰减。会话起点清空状态。 |
| `smooth`、`scrambled`、`bridge` | 在授权快照内解路径图三对角方程，分别使用自然顺序、会话内乱序、两侧一致程度决定中心保真权重。查询时每句一个余弦分数。 |
| `volume` | 用上下文算子自身引入的相关性构造单个行列式点过程核，每步直接在整个未选集合中最大化条件增益。 |
| `stationary`、`semantic`、`defer` | 分别使用固定时间相关核、表示本身的 Gram 矩阵、简单推迟已选发言的相邻句。都从原始向量独立计算。 |
| `full`、`field`、`pinned` | 仅限人工小样本，分别给模型全部资料、唯一精确字段命中或写入时固定的六条。后两者需要预先结构化记录。 |
| `agent` | 模型至多两轮决定原文子串，每轮最多三个词。工具只按来源顺序查找子串，最多五条。最后单独调用一次模型回答。 |

`pair`、`fixed`、`carry` 只用当时已经出现的发言。`smooth` 等快照实验可以用整个已完成会话的前后文，不可直接用于在线预测。应先构造可见集合和边界，再构造表示。撤权、编辑或删除后必须重新计算受影响的会话。此处没有模拟权限判断或考核真实用户数据的可见性。

## 从零运行

在仓库根目录进入 `tools/memory-lab`。建议使用空工作目录，数据和模型不进入 Git。参考环境为 macOS arm64、Python 3.9.6、Node 24.15.0。所有下载仅来自 `sources.json`，按 SHA-256 验证。GitHub 的同一提交压缩包若根文件夹不同，另核对提交标识与读取的各成员哈希。数据使用前请核对各项目许可，尤其是 PerLTQA 的非商业限制。

```bash
cd tools/memory-lab
export R="$(mktemp -d)"
echo "$R"
python3 -m venv "$R/venv"
source "$R/venv/bin/activate"
python3 -m pip install -r requirements.txt
export OPENBLAS_NUM_THREADS=1 VECLIB_MAXIMUM_THREADS=1 OMP_NUM_THREADS=1
export TOKENIZERS_PARALLELISM=false
python3 -m unittest -v
python3 fetch.py "$R/data"
python3 fetch.py "$R/data" --verify-only
export DEVICE=mps  # 也可使用 cpu 或 cuda
python3 encode.py --device "$DEVICE" --data "$R/data" --cache "$R/enc" --model "$R/data/en" lme locomo timl-en qmsum qmsum-val qmsum-train scifact nfcorpus arguana scidocs fiqa
python3 encode.py --device "$DEVICE" --data "$R/data" --cache "$R/enc" --model "$R/data/zh" timl-zh perlt-dialogue
python3 evaluate.py --data "$R/data" --cache "$R/enc" --output "$R/runs" lme locomo timl-zh timl-en perlt-dialogue qmsum qmsum-val qmsum-train scifact nfcorpus arguana scidocs fiqa
python3 shuffle.py --data "$R/data" --cache "$R/enc" --output "$R/runs"
python3 summarize.py "$R/runs" "$R/summary"
python3 audit.py --data "$R/data" --runs "$R/runs" --out "$R/summary"
python3 spans.py --data "$R/data" --runs "$R/runs" --out "$R/summary"
```

调试单项示例为 `python3 evaluate.py --data "$R/data" --cache "$R/enc" --output "$R/single" locomo --methods volume`。全量审计会拒绝缺项。不同硬件和批次舍入可能改变接近并列的名次。编码按唯一文本去重，文档分为无重叠的 254 token 块，询问加模型前缀并截至 510 token，CLS 向量归一化。MPS 使用半精度推理，CPU 使用浮点 32 位。改编码器、文本或顺序时请更换缓存目录。

## 可选的真实模型问答

下面的生成步骤只读取本仓库内的虚构材料。执行 `node` 会把这些材料发送至自己指定的模型服务，可能产生费用。示例适配器使用非流式 Responses API。显式设置 `LAB_MODEL`、`LAB_RESPONSES_URL`（含完整路径）和所需的 `LAB_API_KEY`，也可以提供导出 `modelId` 和 `async complete(instructions, input)` 的无状态模块。没有默认服务或账号。原实验通过仓库的 ApiModel、独立临时轮次和已配置的 Muse Ember 1.1 运行，不依赖示例环境变量。没有把公开语料或真实用户对话发给该模型。

```bash
python3 reader_cases.py --model "$R/data/zh" --device "$DEVICE" --out "$R/reader"
python3 dialogue_cases.py --model "$R/data/zh" --device "$DEVICE" --out "$R/dialog"
python3 pairs.py --model "$R/data/zh" --device "$DEVICE" --out "$R/pairs"
python3 boundaries.py --model "$R/data/zh" --device "$DEVICE" --cases "$R/pairs" --out "$R/summary"
for dir in reader dialog pairs; do
  node reader.mjs "$R/$dir" ./example_adapter.mjs 2 >> "$R/$dir/reader.log" 2>&1
done
python3 score_reader.py --out "$R/summary" "$R/reader" "$R/dialog" "$R/pairs"
python3 explore.py "$R/summary" "$R/report.html"
```

模型条件按键的哈希打散。每阶段最多三次尝试。失败时同一命令会仅补未完成项，内容或模型标识变化则拒绝混跑。更改适配器、模型参数或实验协议时须换目录。若保留从首次运行开始的完整追加日志，`initial_misses` 和 `initial_correct` 会把每次调用已尝试三次仍未完成的首轮任务单独计入，缺失按未答对处理。同一次成功记录中的 `calls` 和 `bytes` 不含废弃请求或早前失败的整题尝试。`ms` 是该次作答任务耗时，包含其内部重试。`score_reader.py` 会检查计划查找轨迹、候选编号及缺项。默认遇到缺项即退出。复核本次留存记录时，须额外给评分命令加 `--count-failures`，它只接受末次日志明确报告的失败，把这些项留在分母、按答错处理，耗时和平均资料量仅基于取得输出的条件。作答不是确定过程，建议复核留存的原始输出并独立重复。

## 如何读结果

- `scores.csv` 是全量排名结果，`counts.csv` 列出剔除原因，`slices.csv` 为数据集自带类别。`median_us` 和 `p95_us` 只计查询排序，排除编码、索引构建和生成。机器并发情况不同，不作为线上延迟承诺。
- `intervals.csv` 记录配对比较，`permutations.csv` 给出 32 个独立会话内乱序的范围。仅对评估指标计算均值，未将任何多次排序用于生成候选。
- `layout.csv` 按证据数量和位置做事后分组。2 至 5 条且至少两条在同一会话相邻，标作 adjacent。其余同数量记作 separated。超过五条时无法五条取全。
- `spans.csv` 将同一会话内连续的金标位置视为一段。首条命中得分，重复命中保留原名次但不再得分。用理想段数归一化。`run_all5` 衡量每段至少一条，`all5` 要求每条都出现。它们对应不同信息需求。空区间表示没计算，零差异则表示估计差异为零。
- `boundaries.csv` 在固定查询和内容下对切断或反转会话关系做一次额外的候选覆盖复核，未再次调用生成模型。
- `reader.csv` 区分答对、资料齐全和两者同时满足。正例按指定片段或正则匹配，无答案题须明确答“不知道”。成对编号要求两者按题目顺序出现。`answers.json` 仅由评分脚本在运行目录生成。

## 数据和相关工作

使用 [LongMemEval-S](https://github.com/xiaowu0162/LongMemEval)、[LoCoMo](https://github.com/snap-research/locomo)、[TimlMemBench](https://github.com/lyirs/TimlMemBench)、[PerLTQA](https://github.com/Elvin-Yiming-Du/PerLTQA)、[QMSum](https://github.com/Yale-LILY/QMSum) 和 [BEIR 的五个任务](https://github.com/beir-cellar/beir/wiki/Datasets-available)。编码器为 [BGE-small-en](https://huggingface.co/BAAI/bge-small-en-v1.5) 和 [BGE-small-zh](https://huggingface.co/BAAI/bge-small-zh-v1.5)。具体提取逻辑见 `corpora.py`。这些成绩不能直接与官方问答榜比较。

方法与已有方向有交集，包括[名次富集统计](https://xl-mhg.readthedocs.io/en/latest/background.html)、[段落聚合](https://arxiv.org/abs/2008.09093)、[上下文表示](https://arxiv.org/abs/2410.02525)与[贪心行列式点过程](https://arxiv.org/abs/1709.05135)。此处检验的具体假设是，能否用产生表示的同一上下文算子的行相关度量冗余。没有完成全面优先权检索。
