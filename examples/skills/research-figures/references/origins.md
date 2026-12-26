# 来源与实现范围

- [ZeroPlot](https://github.com/MisterBrookT/zeroplot/tree/4788337fe7623160fca043f65b6495a5766dc388/skills/zeroplot) 的入口、计算机科学领域说明和 rubric.yaml 启发了问题定义、编辑源、结构验收与具体错误回测。保留 [MIT 许可](../third_party/zeroplot/LICENSE)。该版本域规则属于种子内容。本技能未集成在线编辑器或加载外部子模块。
- [chart-plot 论文](https://vldb.org/2026/Workshops/VLDB-Workshops-2026/DATAI-ADS/ADS26_9.pdf#page=4) 对应案例见图 3 至图 6。采用了真实栏宽复查和按目标会议提取样式的思路。本文的自动检查针对 Matplotlib 画布，实际模板编译和局部修订由使用技能的助手完成。
- [K-Dense scientific-visualization](https://github.com/K-Dense-AI/scientific-agent-skills/tree/06ce43d059369d7e1d7c3dad9f9df57c120f9368/skills/scientific-visualization) 的原始 _common.py、image_metadata.py、palette_audit.py、color_palettes.py 位于 third_party/kdense。figure_export.py 仅提取了通用导出部分，并调整依赖提示与文件头。不继承其出版商参数快照。[MIT 许可](../third_party/kdense/LICENSE.md) 随附。
- [案例索引](library.json) 逐条记录原文地址、PDF 页序和图表号。使用的是原论文的设计观察，技能包不含论文原图或数值。案例包含对照性反例，审美判断不代表论文原作者背书。[案例页](../assets/gallery.html)在本机展示论文局部和整页。可分发包只附来源、标注及基于模拟数据的独立示例。sha256 对应定位时核实的 PDF 版本，roi_440 记录按长边 440 像素渲染完整页面时从左上角起算的左、上、右、下边界。本机原图缓存仅作视觉审查。更新时同时核对图号、页序、定位框、PDF 版本和任务标签，并同步案例浏览页。
- [Hao Liu, Academic Figure Skill](https://github.com/liuhao030922/academic-figure-skill/tree/8cf356ccdd00fe71eae67084bccc99b2ed784461) 的 paper_style.py 与绘图示例启发了可组合的填充、边线、基准和数据标记。数值列来自一次实际绘图里的行对齐设计，由本技能独立实现。palette_pairs.py 改编自 tools/validate_palette.py，保留模拟矩阵和 OKLab 常数，改为检查调用者提供的颜色并支持透明填充。随附 [MIT 许可](../third_party/academic-figure/LICENSE)。

## 同篇多图与修订

以下做法经阅读源码后独立实现。参考项目中的流程、阈值和样式均不充当出版标准。

- [FigMirror](https://github.com/VILA-Lab/FigMirror/blob/11631cc31a3ff9f39e0db661c8e08eb480489803/.codex/skills/figmirror/references/orchestrator-codex.md#L291-L305) 的局部修订和已认可特征保留，对照 [参考观察](https://github.com/VILA-Lab/FigMirror/blob/11631cc31a3ff9f39e0db661c8e08eb480489803/.codex/skills/figmirror/references/aesthetic-library.md)。
- [Paper Figure Creation](https://github.com/Mishrakshitij/paper-figure-creation-skill/blob/b9a7cc499ca9ffddb14fe804ee43495194a319c6/skills/paper-figure-creation/scripts/render_graphs.py#L115-L154) 的方法身份、跨图约定和冲突检查。
- [Paper Figure](https://github.com/bigohofone/paper-figure-skill/blob/c814b23db96e8bdbd83b676b04f95fc227083137/skills/paper-figure/assets/paper/checks.py#L345-L406) 的设计文件和具名系列检查。明度差仅用于提醒。
- [SNL-UCSB](https://github.com/SNL-UCSB/data-visualization-skill/blob/a867e9582ef3b735b47fd66f0697cef141373907/reference/before_you_plot.md) 的预期、意外与成稿试读。
- [Academic Figure](https://github.com/liuhao030922/academic-figure-skill/blob/8cf356ccdd00fe71eae67084bccc99b2ed784461/SKILL.md) 的图形选择和配色层次。sweep_focus 来自实际扫参图对连续入选档位的表达需求。

## 比较与读图复核

- [SNL-UCSB 的问题拆解和反例复读](https://github.com/SNL-UCSB/data-visualization-skill/blob/a867e9582ef3b735b47fd66f0697cef141373907/SKILL.md#L301-L325)及[输出核对](https://github.com/SNL-UCSB/data-visualization-skill/blob/a867e9582ef3b735b47fd66f0697cef141373907/reference/figure_presentation_gate.md#L178-L196)启发了跨行反查与缩印检查。
- [FigMirror 的参考特征和局部布局区分](https://github.com/VILA-Lab/FigMirror/blob/11631cc31a3ff9f39e0db661c8e08eb480489803/.codex/skills/figmirror/references/drawer.md#L150-L168)及[保留已确认属性](https://github.com/VILA-Lab/FigMirror/blob/11631cc31a3ff9f39e0db661c8e08eb480489803/.codex/skills/figmirror/references/reviewer.md#L361-L403)启发了修订检查。行位置测量、标签布局指纹及绘图辅助函数按本地问题独立实现。
