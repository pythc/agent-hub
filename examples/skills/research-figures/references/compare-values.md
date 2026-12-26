# 图形与数值列

按读者要完成的比较选择表达。图和列都使用同一批记录、同一个排列和同一轮舍入。行少、查数简单时可以只用直标。多列指标量纲或方向不同，可并列独立的图轴，保留统一行序与各自单位。小差值可以单独画，原值留在旁边。仅有各组标准差时，不能把它当作差值的置信区间。

## 按需组合

- 一眼看方向时，位置和线条负责传达主要关系。浅填充可提示分组，边线和点形在灰度下仍应清楚。只对有实际意义的对照着重，避免每组都做底纹。接近的值需要分辨时，优先保留读数空间。
- 区间用已有上下端点。条形起点由科学问题决定，单纯比较原值时条形通常从零开始。要显示相对某个目标的偏差，可以明确标出目标线和单位，解释左右方向。无自然起点、局部放大或对数轴可直接用点。截断的轴上不要用从截断位置开始的条长表示绝对数值。
- 若需要读数列，可在点图、森林图、哑铃图或其他已有图旁添加。长短不一的标签和不同指标分别占列，小数位与数据精度一致。单位和共同限定写一次。检查缩印时表头与参考线文字、数字与网格线是否冲突。必要时调整位置或淡化背景线，不能遮住数据。

下例中 `rows` 为已有数据，含名称、点估计和已核实的上下界。选择合适的名称和格式，留出图旁空间。接口只依赖 NumPy 和 Matplotlib，独立交稿时可附 `paper_marks.py`。

```python
import matplotlib.pyplot as plt
from paper_marks import row_marks, value_columns

y = list(range(len(rows)))
fig, ax = plt.subplots(figsize=(140/25.4, 76/25.4), layout="constrained")
center = [float(r["estimate"]) for r in rows]
bounds = ([float(r["low"]) for r in rows], [float(r["high"]) for r in rows])
marks, bars = row_marks(ax, y, center, bounds=bounds)
ax.set_yticks(y, [r["label"] for r in rows])
ax.set_ylim(len(y) - .5, -.5)
value_columns(ax, y, {
    "Estimate": [r["estimate"] for r in rows],
    "Interval": [f'{r["low"]} to {r["high"]}' for r in rows],
})
```

`row_marks` 可独用。省略 bounds 只画点，传入明确的 baseline 加条形。可按组设置 color、fill、marker。上下界相等或与点重合时看实际成图，避免读者把舍入到零的离散程度误读为无误差。它不计算统计量，不填补缺失。缺失项如实标注，仅将有观测的行及对应位置传给标记函数。

`value_columns` 接受标题到显示文本序列的映射。列按从轴向外的顺序添加，side 选 left 或 right。pad、gap、header_pad、fontsize 均以磅为单位。测量字宽后再放置，纵坐标与数据绑定。含同侧刻度时留足 pad。返回标题和单元格文字对象供调整。图幅过窄时减少列数或换构图。

## 色对检查

```python
from palette_pairs import palette_pairs
pairs = palette_pairs({"series A": "#427A95", "series B": "#7D6AA5"})
```

传入实际需辨别的系列颜色，按需给出不透明 background。返回每对在常规视觉及三种全强度色觉模拟下的最小 OKLab 距离乘 100、对应模式和常规距离。越小越值得看图确认。相似颜色可用点形、线型、分区或直接标签区分。单一背景的近似模拟无法涵盖纹理、混色、印刷与个体差异。建议仅作检查线索。publish 接收 2 至 32 个颜色时会把最多五对最接近的组合写入 review.json 的 closest_palette_pairs，不改图，不决定通过与否。
