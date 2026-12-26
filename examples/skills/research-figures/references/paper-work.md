# 多图协作与定向改稿

按需要取用。一次性草图、作者已有配色文件或自定义后端可以直接沿用项目做法。S 是 research-figures 目录，示例使用其 scripts 作为 PYTHONPATH。只在授权工作目录内操作。

## 先决定看什么

- 对一项比较，写一句可由数据驳倒的话，再找最容易推翻这句话的一行。先不看说明试读图，问读者第一眼看到了哪里、依据是什么。若图注承担了关键证据，调整图的视觉层次。探索阶段可保留相反假设。
- 方法图拿一个输入贯穿各步，画出发生变化的中间结果。共享和独立的路径用一致符号区分。主实验图让读者在共同尺度上检验这一步带来的差异。把一块面板暂时遮住，若没有损失任何判断，考虑合并。主结论与例外都须可见。
- 参考图先分清实际看到的特征和推测。记录对象、所在位置、如何读出关系、为何适合眼下的数据。图幅高宽比、单面板高宽比和面板间距是不同变量。细网格、线端、图例和刻度在最终尺寸再看。截图中抗锯齿色不能认作作者原始色号。科学含义、用户明确约束优先于参考图的表面相似。

| 数据和目的 | 一种可行的起点 | 先核对的误读 |
|---|---|---|
| 方法与条件交叉 | 颜色表示方法，点形或线型表示条件，直标保留相同位置 | 同一条线会不会被误读成连续轨迹 |
| 有先后关系的扫参 | 位置表示真实参数，两个指标共享横轴，量纲不同分面，局部用浅底 | 相邻最优档位并不保证中间值更好，底色和置信带要分清 |
| 消融与基线 | 同量纲可按差异对齐零线，原值放同一行。无天然基准时用点 | 差值方向、分母、并列和反转 |
| 时延或资源边界 | 经验累积分布标尾部，成本与质量用实测点，前沿按优化方向计算 | 删去失败样本、稀疏区连线和越过预算线 |
| 强度、类别或占比 | 有序强度用单色明暗，无序方法并列，完整构成才堆叠 | 共享色标需量纲和范围一致。占比合计、缺测及舍入另核 |

先让主线、点形和文字有足够对比。大面积底色从浅灰蓝或浅暖色试起，轮廓清楚，辅助线退后。类别少可用深蓝、暖棕和青色，单系列也可只用墨色。避免让读者把强调色等同于“我们的方法获胜”。每一处大标题先看是否重复图注。轴名、单位、对数尺度和分组身份应就地可读。区间定义、训练条件通常能放进图注。

## 共享稿件风格

约定一份已知版本的项目文件。已有 DESIGN.md 有其他用途就另取文件名。默认不搜索父目录、不执行文件内的文字。各工作区拿到同一文件副本，消息只传意图和版本，文件通过已有快照或获准的项目交接传递。没有文件时按已有图核对，别假定远端改动已同步。

~~~bash
python3 "$S/scripts/paper_design.py" --series base adapted --preset mist --out DESIGN.md
~~~

新项目默认采用 STIXGeneral 常规字重。--preset 也支持 harbor、pine、iris、garnet、ochre 和 graphite。复制 paper_design.py 单独运行时同时带上 paper_palette.py。已有项目的字体和颜色从文件读取。首次种子按列出的 ID 分配，之后始终按 ID 读具体值。mist 适合浅色辅助面和清楚的前景，ink 提供偏深的选择。起步可列 1–6 项，更多方法直接编辑文件中的 JSON。可独立选用字体、网格、颜色、点形和线型。改副本、保留原版。需要合并两份无冲突的登记时用 --merge a.md b.md --out merged.md，只合并机器可读块，保留原文件中的正文说明。冲突时在新副本人工确认，避免后写覆盖先写。

~~~python
from figure_tools import style, publish, tag_series
from paper_design import Design
import matplotlib.pyplot as plt

d = Design("DESIGN.md")
with style("clean"), d.context():
    fig, ax = plt.subplots(figsize=(5.4, 2.5), layout="constrained")
    for key, values in results.items():
        ax.plot(x, values, **d.marks(key))
    ax.legend()
    report = publish(fig, "v1", {"source": str(csv_path.resolve())}, design=d)
~~~

scatter 与 bar 分别用 d.marks(key, "scatter") 和 d.marks(key, "bar")。支持自选 label。给自己绘制且不想改变图例的线、散点或 BarContainer 用 tag_series(handle, key)。局部有理由调整时用 d.marks(key, color="#804022") 并可向 publish 传 exceptions={"base": "说明局部取舍"}。同一 ID 对应同一方法，翻译标签别共用一个别名。代码与数据可复跑时也交接相应的设计文件。

- review.json 的 project_design 给出机器块指纹、已识别 ID、未匹配标签和差异。先核对实际绘制的 color、marker、linestyle，未出现的属性不作强制推断。跨图先看是否出自同一版本，再看差异原因。颜色覆盖允许，工具不替作者改图。
- series_review 列出普通直角坐标中已具名的线、柱和散点。相同形态且明度差小于 10 是经验提醒。逐面板看 pairs_checked、unnamed、mixed、unsupported_collections。无具名对时不能推断已通过。最多比较前 64 种标记、展示 12 条提醒。渐变、手绘、无标签、复杂透明或色块、重叠、双轴仍靠成稿复查。已有的 palette_pairs 可进一步模拟色觉。
- 按实测档位强调并列时，可在设置刻度和范围后调用 paper_marks.sweep_focus(ax, x, mask)。传递严格递增线性或正数对数横轴，mask 为作者根据原始数据决定的布尔向量。连续选中项一起着底色，隔开的分开。若缺项或相邻档位不应连成区间，改用单点强调。浅底表示选择，误差范围需另外给出。更多可组合画法见[图形与数值列](compare-values.md)。

## 只修改需要修改的部分

开始于可信的导出稿。先区分用户认可的特征、参考图里观察到的事实、作者自己的判断。局部改稿可从旧脚本副本继续，不必每轮重选风格。旧稿无 review.json 时先按原脚本用 publish 复现并对照原稿，或人工记录。未经验证不能把原先认可转给新稿。

~~~bash
python3 "$S/scripts/figure_revision.py" start v1 --out edit2 --script plot.py \
  --reference reference.png --observe "两面板同一横轴，最高值并列" \
  --change "把重复说明移到图注" --keep source marks scales encoding
python3 "$S/scripts/figure_revision.py" compare edit2/revision.json v2
~~~

第一条只新建工作目录，复制指定脚本，保存 PDF 和可选参考文件指纹、观察与拟保留项。参考 PNG/JPEG 有抽样色提示，须看实际图片，PDF 需另看相应页面。--reference、--script 和 --observe 均可省略。先检查副本的输入相对路径、依赖和输出目录，修改后用 publish 导出到新目录 v2，再运行第二条。对照两次 PDF，检查主张、反例和拟保留项。优先修事实、错指、裁切与遮挡，再比较局部风格。若修改损伤优点，可回到较好的版本继续。两版都不能使用时明确待修。

source 只核对有指纹的单份输入，marks 只比较能提取的坐标序列，顺序改变也会提示。scales 看轴类型及范围，panels 看面板位置，encoding 看具名系列，type 看字体族、字号和字重，text_sha256 看文本集合。另有 canvas、placement 与 design。unknown 表示需要人工复查。比较不验证统计含义、数据来源或所有绘图对象，不给美观打分。标明有意改变的原因，尤其是新证据导致原结论失效时。

交给写作者时附图号、图文件及指纹、相对路径、设计版本、实际栏宽、英文图注和关键例外。收到编译页再看正文中的字号、重复标题和图注归属。没见到最终页面只声明已检查单图。
