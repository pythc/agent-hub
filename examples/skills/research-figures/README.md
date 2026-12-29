# Research Figures

[科研协作团队](../../teams/research-publication-team.yaml) 的 `paper-figures` 成员按名称加载 `research-figures`。将整个目录放到宿主已配置的技能目录中，保证同名技能只有一份。更新时保留本机的论文缓存和个人偏好。工作流从 [SKILL.md](SKILL.md) 开始。

## 绘图

在此目录下使用有 Matplotlib 3.9+、NumPy 和 Pillow 的 Python 3.11+ 环境。例子从 CSV 读取两条示例曲线，输出路径需要是新目录。查看 [绘图说明](references/plotting.md) 了解更多图形、数据约束及验证方法。

~~~sh
w=$(mktemp -d)
printf 'series,x,y\nA,1,2\nA,2,4\nB,1,1\nB,2,3\n' > "$w/input.csv"
python3 scripts/render.py line "$w/input.csv" --xlabel Step --ylabel Score \
    --width-mm 120 --height-mm 70 --palette harbor --out "$w/figure"
~~~

默认正文用常规衬线字重。已有项目可沿用原来的字体和方法映射。换色时可指定 harbor、pine、iris、garnet、ochre 或 graphite。保留点形、线型及直接标签等辅助编码，按实际栏宽复核。运行 `PYTHONPATH=scripts MPLBACKEND=Agg python3 tests/check_styles.py` 测试字重、配色、共享设计与导出。PDF 预览可选装 Poppler。

## 方法首图

为论文设计方法首图时，可用以下命令定位 [A、B、C 三张本地样图和绘制说明](references/figure1.md)。保留整个技能目录，宿主只读到 SKILL.md 时无法直接使用样图和组件。图号检索和统计图仍使用原有命令。

~~~sh
python3 -B scripts/find_reference.py "Figure 1 展示缓存如何改变读取路径" --author --figure1 --width-mm 92
PYTHONPATH=scripts MPLBACKEND=Agg python3 -B tests/check_figure1.py
~~~

## 资料范围

仓库包含[案例索引](references/library.json)、模拟示例、用于偏好界面的固定候选图和[第三方来源](references/origins.md)。论文 PDF、原页缓存和个人选票均留在本机。可用 `python3 scripts/reference_cache.py /path/to/local-pdfs` 从已有 PDF 构建缓存，文件名及版本须与索引相符。偏好数据的存储位置与使用方法见[本机偏好说明](references/preferences.md)。
