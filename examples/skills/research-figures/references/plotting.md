# 制图与复核

`S` 为技能目录，`W` 为本任务获准使用的工作目录。检索、制图和比较离线运行。仅 study_reference.py 的显式 --fetch 选项请求公开论文。检索只需 Python 3。绘图建议 Python 3.9+、Matplotlib 3.9+、NumPy 和 Pillow。PDF 预览用 Poppler 的 pdftoppm，元数据检查 PDF 另需 pypdf。优先用现有环境，缺包时按需用工作区内虚拟环境，不改系统 Python。无预览工具时可用其他 PDF 渲染器或直接检查导出的 PNG，说明实际验证范围。

## 按问题选择绘图起点

先看原图里有效的视觉关系，再按版面调整。CLI 默认 --style auto 按图型给出起点。自定义图从 style 返回的局部色表取色，旧常量 COLORS 只保留给历史脚本。已有稿件优先沿用既有映射。各方向都可按需要改动。

| 方向 | 优先呈现 | 取舍 |
|---|---|---|
| frontier | 预算与性能 | 灰色保留全部观测，深绛突出可选项。名称密集时只直标决策相关点，其余用图旁短表或附表 |
| paired | 配对个体与变化 | 深灰细线配一种强调色。例外用点形或线型再编码，比较变化时优先一个中心统计量 |
| samples | 组间分布 | 衬线字、靛蓝与赭色、直接组名和轻轴线。原始点与简短汇总避免互相盖住 |
| trajectory | 趋势与时序 | 蓝与莓色配不同线型，稀疏水平参考线。先辨时序，标注放不下就把峰值写入图注 |
| estimate | 效应范围 | 森林绿与紫色、纵向参考线、共同行序，用于比较点估计及其区间 |
| clean / serif | 沿用历史项目 | 保留旧样式的轴线与色序，字体按正文设置 |

## 字体和配色分开选择

默认 `--typeface paper` 使用 STIXGeneral 常规字重，缺少的字符依次尝试 DejaVu Serif 和已安装的中文字体。英文及数学字形随 Matplotlib 提供。使用中文时请确认实际 PDF 无缺字。旧项目如需复现原样，可显式使用 `--typeface legacy` 或 `style("clean", typeface="legacy")`。check_figure 返回的 typography 是文字对象请求的字体与字重，数学排版、字体回退和最终嵌入以 PDF 为准。

| 名称 | 前两种颜色 | 用途示例 |
|---|---|---|
| harbor | 海蓝 / 赭橙 | 基线与改进 |
| pine | 松绿 / 莓紫 | 分组比较 |
| iris | 鸢紫 / 青绿 | 成对趋势 |
| garnet | 石榴红 / 钢蓝 | 两种条件 |
| ochre | 棕赭 / 湖青 | 多面板比较 |
| graphite | 炭黑 / 石墨灰 | 黑白印刷，配合点形和线型 |

自选 `--palette pine` 即可在当前轴域和图型下换色。省略该参数时保留原方向的配色。自写脚本可单独复制 `paper_palette.py`，用 `SCHEMES["pine"]` 取六色。逐个按方法 ID 关联，不能因为换图后数据行的先后不同就交换系列。单色方案或多系列尤其需要标记、线型、纹理或直接标签。热图和计数图使用连续梯度。具名方案的增量图用第一色表示正、第二色表示负。热图指定 center 时低端用第二色，高端用第一色，中点近白。graphite 使用由浅到深的单向灰阶，需保留数值与符号。各图共享颜色含义时，先确定映射再核对。

~~~python
from figure_tools import style
with style("trajectory", palette="pine") as colors:
    # 在上下文内建图及导出。以 method ID 为键，按原有方法顺序分配。
    if len(method_ids) > len(colors):
        raise ValueError("Choose more encodings or split the panel")
    by_method = dict(zip(method_ids, colors))
~~~

另存多套稿时，将同一个绘图函数传入不同 palette，并用不同输出目录。保留相同的字体、画幅、轴域、图例、统计处理和数据标签。回读端点、缺测、注释颜色与灰度效果。配色方案无需互相投票。

## 快速模板

从来源生成 UTF-8 CSV，保存聚合代码、单位、来源、排除规则和种子。模板接受处理完毕的表，不推断单位、估计量或重复实验。按首次出现顺序安排分类与系列。数字只放数值，不加单位或千分符，列名区分大小写。

| kind | CSV 表头 | 要点 |
|---|---|---|
| line | series,x,y | 数值 x 升序，系列内 x 唯一，显式空 y 或 NA 断线，整行缺失不能自动感知。给 --xlabel 和 --ylabel |
| bars | series,category,value | 完整交叉表，保留零基线。给 --ylabel |
| interval | label,estimate,low,high | 独立提供上下界，按原顺序。给 --xlabel 和 --interval 说明区间，可用 --reference 0 标记差值基准 |
| delta | label,before,after | 逐行列出两列原值和带正负号的 after − before。给 --conditions A B、--metric 指标与单位，可给 --xlabel 行标题。允许显式缺测。差异不等同于显著性 |
| paired | id,before,after | 一人一行，缺对先单独报告。给 --ylabel，可用 --conditions 前测 后测 |
| counts | row,column,k,n | 每格一行，0 ≤ k ≤ n 且 n 为正整数，两项都空表示缺测，数字呈现 k/n，颜色表示事件占比。--metric 标明同一事件 |
| heatmap | row,column,value | 每格一行。缺测空值显示破折号。--metric 指标和单位，有明确中心才用 --center 0 |
| scatter | label,x,y | 标签唯一，默认超过 8 点只绘点，可重复 --label 名称指定直标，始终保留全体点与原始标签表。给 --xlabel 和 --ylabel |
| ecdf | series,value | 输入独立原始观测，保留重复值，不支持删失。给 --xlabel 和 --ylabel，纵轴按百分数显示累计比例 |

```bash
python3 -B "$S/scripts/render.py" line "$W/summary.csv" --out "$W/v1" \
  --width-mm 87 --height-mm 56 --xlabel "Batch size" --ylabel "p50 latency (ms)" \
  --xscale log --palette harbor --note "One median per measured batch size"
```

优先填真实栏宽。--style 可指定上表中的任一方向。--min-pt 仅为提醒阈值，默认 6.5 pt。支持部分数值轴 --xscale log 或 --yscale log，底数为 10，不接受非正值。折线图默认保留间隔足够的稀疏实测刻度。--xticks data 强制使用全部实测 x 标签，--xticks axis 使用坐标轴定位器。只把已经存在的连续关系连线。缺测要保留该行并将 y 留空。默认模板为单面板，分类系列最多六条。特殊面板组合、重复测量估计、复杂图例等用下方源码方法。

每次 --out 指向新目录。figure.pdf、figure.svg 与 figure.png 供选用，figure.export.json 记录导出参数和传入的来源信息。使用 render.py 或自行填写时可含源表 SHA-256，review.json 写检查结果。proof.png 和 gray.png 为实际 PDF 首页的目标宽度预览。CLI 的 palette_review 提示背景对比和灰度近似的数量，marker_warnings 标出相同 x 附近可能叠住的跨系列标记，需看图确认。marker_locations 记录至多 20 处候选及绘图坐标。重合可能正是研究信息。按主要问题判断需要解释、局部标注或增加辅助面板。返回码 2 时阅读报错，若已生成 review.json 则逐项核对 findings，处理真实问题后用新目录复跑。缺少 pdftoppm 会写明跳过预览。SVG 文字可选取但字体依赖接收环境。交付可复现脚本时留好相对路径、参数与必要的脚本依赖。只交一张图时不要一并发送检查目录。

## 需要比较构图时

- 单面板 interval 可选 `--layout columns` 加上与各行对齐的 Estimate、Interval 数值列，沿用输入精度。`--interval` 的统计定义进入导出记录，正文图注中应明示该定义。宽度不足可用默认布局或自定义[图形与数值列](compare-values.md)。

- 有序趋势可用 line 的 --layout direct。短系列名直接放在终点旁，末端拥挤或不齐时尝试外置图例。两条曲线在某个实测 x 难区分时，可附 --focus-x 具体数值，显示两组原值。自动位置仍须看图，若空间不足可改放图注。只在所有关键系列都可辨时保留。
- 要查看每档差距，用 line 的 --layout aligned --delta-unit ms。上层保留两条原始曲线，下层画第二个系列减第一个系列。顺序按 CSV 首次出现，写清单位。要求相同的 x 集合，仅在双方有值的点计算。若输入是中位数，下层是中位数之差。不能把它解释成逐人差的中位数，也不估计显著性。仅为读者定位变化而连线，不能从交点推出精确阈值。
- direct 与 aligned 可用 --zero 把零纳入线性纵轴。--zero 不移动测量位置。趋势面板 log 轴与原单位差值的含义不同，建议图注解释。默认系列样式与通用模板有区别，整篇保持同一方法配色、线型与命名。
- 多条件区间在 interval 表中加 panel 列，填完整的 panel × label 网格，所有列使用同一量纲。--layout grouped 在各方法行内比较 2–3 种条件。--layout facets 对 2–6 种条件按列分面。每组按首次出现顺序，共用横轴与行序。这两种布局把 --interval 的定义写入导出记录，须在图注写明估计量、范围定义和 n。只写 --note 也不会自动在图上印出内容。

以下两次使用同一张 series,x,y 表，示例假定 y 是中位延迟，x 是并发数，系列为两种策略。依题意换成实际名称、数值和单位。

```bash
python3 -B "$S/scripts/render.py" line "$W/summary.csv" --out "$W/a" \
  --width-mm 85 --height-mm 50 --xlabel "Concurrent requests" --ylabel "Median latency (ms)" \
  --layout direct --zero
python3 -B "$S/scripts/render.py" line "$W/summary.csv" --out "$W/b" \
  --width-mm 85 --height-mm 66 --xlabel "Concurrent requests" --ylabel "Median latency (ms)" \
  --layout aligned --delta-unit ms --zero
```

有条件时优先[独立评审](independent.md)，也可用[同栏宽评选](review.md)中的 judge.py 自评。输入来自单一 CSV 时在 provenance 中传入原文件的 sha256 或 source_sha256。若 source 为有效的单个本地 CSV、TSV、XLSX、Parquet、JSON 或 Feather 文件的绝对路径，导出时自动计算摘要并与已有值比对。两个字段都传时须一致。稳妥起见，在读入原始文件时就记录摘要，避免只校验导出时的文件。不同输入摘要不可混评，缺失时另行核实。

## 自定义绘图

以下为接口片段。数据由项目读入，不把示例常量当作实测。可在任务副本里调整脚本。复用文件夹时保留 scripts、third_party 的相对位置与许可证。

```python
import sys, os
from pathlib import Path
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
sys.path.insert(0, str(Path(os.environ["S"]) / "scripts"))
from figure_tools import style, publish, check_figure, LabelPlacer

with style("trajectory", cjk=False) as colors:  # 有中文时用 cjk=True
    fig, axes = plt.subplots(1, 2, layout="constrained",
                             figsize=(174/25.4, 60/25.4))
    # 完成两块面板的数据、图例与轴限。按需在第一块强调已核实的关键点
    # axes[0].plot(xs, ys, color=colors[0])
    # placer = LabelPlacer(axes[0])
    # placer.add((x0, y0), short_name, fontsize=7.5, color=colors[0])
    # print(placer.unplaced)
    report = publish(fig, Path(os.environ["W"])/"r2",
                     {"source": source_name, "transform": analysis_note},
                     target_mm=174, min_pt=7, colors=colors[:2])
    print(report["findings"],report["annotation_review"])
```

在 shell 中先 export S W。只检查已有 Matplotlib Figure 时使用 check_figure(fig, width_mm=最终栏宽, min_pt=字号提醒值)。样式上下文不写全局配置。文字含美元符号时按需转义或局部禁用数学解析，不要禁用对数轴刻度所用的公式解析。长度使用 mm，字体和线宽使用 pt。避免在定尺寸导出时自动裁紧页面。

### 直标与检查

在最终轴限、数据、布局与图例确定后，每个面板建立一个 LabelPlacer。按优先级传入数值数据坐标和短标签。add 返回 Annotation，找不到合适位置时返回 None 并记录在 unplaced。必须核对未放下的名称，改用图外索引或共用图例，并保留点的位置。布局变动后重建，最后仍要检查。

check_figure 会检查标签框与可见曲线、误差线和散点的重叠。label_mark_conflicts 给出位置与相交类型，rect_fraction 是以左下为原点的画布比例坐标。annotation_review 提示重复句型、数字密度和需要核实的指标命名。显式箭头的连线不计入自身文字框，另查是否穿过别的标签。outside_layers 列出直角坐标轴中完全超出横轴或纵轴范围的折线、散点与线段集合。常见原因为原始点与汇总层换算不同，或特意放大局部。显式标记的部分裁切另见下文。遮盖、旋转字、填充区域、标注引线、背景图和不同后端渲染的细节还需目视确认。大画布可用 120–160 DPI 作图，另选导出 DPI。

### 数据复核

- point_coverage 逐层给出直角坐标下 scatter 和显式折线标记的有限点数、坐标范围内的点心数、越界点数和部分原始位置。一个点同时越过两轴只计一次。图层可能重复突出同一批数据，请逐层对照原始表，不能相加。故意放大的图也会提醒，核对全图和图注所述范围。这里没有检查上游已被过滤的行、点之间相互遮挡、点的边缘、自定义裁剪路径或任意坐标变换。无标记连续曲线的两个端点可能本来就延伸到视窗外。
- line_marker_mismatches 比对分开绘制的同色折线和标记。纵值序列相同且横坐标稍有错位时，用渲染后的线段核对标记位置。优先使用 ax.plot(x, y, marker="o") 一次绘制。拟合线、不同颜色、次序打乱或多个候选无法唯一对应时，需要单独核对。
- rounding_review 对同一批点、均值或中位数参考线和数字标注进行保守比对，提示疑似连续舍入。只处理可辨认的简单无权汇总。先核对原始分母、量纲、权重与统计定义，图注另行验证。精确计算结果保留到格式化输出时才取舍。
- 以上可疑项同时写入 findings。检出后先查原因，保留数据，修订后用新目录重画复查。空列表不能替代统计审查。


## 复核工具

以下命令仅在任务确实需要制图或生成预览时使用。纯咨询不要创建预览文件。

```bash
python3 -B "$S/scripts/figure_tools.py" "$W/figure.pdf" --width-mm 87 --out "$W/proof-v1"
python3 -B "$S/third_party/kdense/scripts/image_metadata.py" "$W/figure.pdf"
python3 -B "$S/third_party/kdense/scripts/palette_audit.py" --color 00595F --color BC4827
```

- 打开最终 PDF 的彩色与灰度实渲染。核对小字号、边缘、图例、面板之间的距离，刻度缩放后是否清晰。颜色检查依赖真实背景和使用角色，不能单靠灰度或一个阈值判定无障碍。
- 成稿字号约等于原字号 × 放置宽度 ÷ 导出宽度。优先直接按目标尺寸生成。仅有单图 PDF 时可做等宽试排，不能说已经在论文中验证。LaTeX 中可在获准的稿件副本对应位置用 `\typeout{FIGWIDTH=\the\linewidth}` 读取实际宽度，TeX pt 换算为毫米乘 25.4/72.27。用同模板、同栏宽、同图注检验，避免改动主稿。Word 检查实际放置尺寸及导出的整页。
- 版面脚本是辅助筛查。复杂标注、透明度、图例与图像交叠及各种字形仍需目视判断。遇到冲突优先换布局，处理后再核查。脚本不会校验统计结论和期刊合规。
