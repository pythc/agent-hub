# 普通 Chat 的多 Agent 协作与长资料续接

2026-12-11 · Muse Ember 1.1 · OpenAI Responses · Node 24.15.0

这次检查两个问题。主控与两名成员完成同一项核验时，合并 Todo 更新、精简报告交接能否减少模型调用？检索链拉长后，延后索引旧证据能否保住缓存，并让后续追问仍然读到原文？

## 实测结果

| 任务 | 配对数 | 答对 A / B | 模型步骤 A → B | 总 Token A → B | 总量变化 | 未缓存输入 A → B | 缓存输入占比 A → B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [普通 Chat，主控加两名成员](runs/team.jsonl) | 3 | 3 / 3 | 56 → 41 | 432,570 → 329,596 | −23.81% | 273,086 → 230,944 | 34.44% → 26.54% |
| [六馆连续查阅和追问](runs/long.jsonl) | 1 | 1 / 1 | 11 → 11 | 70,787 → 75,594 | +6.79% | 55,797 → 49,176 | 19.07% → 33.14% |
| [十二馆连续查阅和追问](runs/extended.jsonl) | 1 | 1 / 1 | 15 → 15 | 134,410 → 135,545 | +0.84% | 107,292 → 87,810 | 18.58% → 34.00% |
| 全部正式配对 | 5 | 5 / 5 | 82 → 67 | 637,767 → 540,735 | **−15.21%** | 436,175 → 367,930 | 29.34% → 29.37% |

- 三次团队对照均实际启用了 east 和 west，两名成员的运行时间有重叠。Todo 写入从 36 次降到 23 次，其中失败调用从 3 次降到 0 次。主控用量合计从 163,587 降到 125,947，成员用量从 268,983 降到 203,649。
- 团队逐对总量为 184,172 → 86,789、151,880 → 111,964 和 96,518 → 130,843。第三对的主控从 43,092 降至 42,615，成员从 53,426 增至 88,228。该对 B 有四次网页读取和两次工具描述查询，A 有两次网页读取。记录只支持观察调用差异，无法单独归因。
- 长资料两组合计总量增加 2.90%，未缓存输入下降 16.01%。十二馆用时从 28.5 秒增至 38.3 秒。缓存占比和总用量需要同时检查。五对里有三对总量增加，合计变化受前两次团队运行影响较大。
- 未缓存输入按每步输入减缓存输入计算，汇总下降 **15.65%**。总量按模型输入加输出累加，缓存输入已经包含在输入中，推理 Token 已包含在输出中。命中占比按累计缓存输入除以累计输入计算。每步按回执 ID 合并快照，保留所有实际调用，包括失败工具前后的模型步骤。缺失步骤计量时总量记为 null。用时和成员起止均以毫秒记录。

## 运行条件与判分

A 基线为 `035cd971fdf3ad6089fade4613971a4008dc330f`。B 在同一基线的开发工作区内分阶段实测，合入的实现为 `5d7bff6dbadaedc399a1791e03a5ee74d5b54e1b`。实测后还补了非 Responses 后端的轮次记录、部分计量处理、前端刷新和测试。没有逐轮冻结开发工作区。模型名为 `muse-ember-1.1`，服务端权重版本和缓存冷热由提供方管理。两臂沿用同一后端，每次模型运行上限 32 步、64 次工具调用，超时 240 秒。模型在本地隔离的 Runtime 或 Direct 工具层中运行，检索内容均为固定模拟资料。

B 同时调整了多处机制。缓存输入达到本步输入的一半时，最多合并两批旧网页证据索引，遇到窗口压力、跨轮或等待达四步时收回。子 Agent 报告附章节位置和最近检查点，批量委派可直接显示最多 12 KiB 的结果，并受工具预算限制。模型可合并 Todo 更新，自行决定并行、委派和回读。Code Mode 支持有界日志输出。单轮累计统计和最近一次上下文窗口分别展示。

1. 团队题通过[普通 Chat 驱动](../../../../tools/benchmarks/direct-web-tokens/team.mjs)调用[模拟 MCP 档案](../../../../tools/benchmarks/direct-web-tokens/archive.mjs)。核对两馆终审值、作废初报、合计、排除线上人数的口径和两条段落原文。`n=0` 直接创建 Runtime，`n=1,2` 使用临时宿主和测试账号，配对内入口一致。每次使用全新状态目录。执行顺序为 AB、BA、AB。
2. 档案链经过[Direct 工具层和真实模型](../../../../tools/benchmarks/direct-web-tokens/long.mjs)，使用一个子 Agent 角色逐馆查阅，再追问第二馆第 11 段。逐馆数字要与段落标识匹配，还要答对总和与复核批号 `903768`。两组均采用普通续接。`n=0` 为早期尝试，其中十二馆 B 用了 153,844 Token。增加等待上限后，两臂都重跑，采用 `n=2` 的配对。归档保留早期的四次运行。
3. [Code Mode 专项](runs/code.jsonl)在一次程序调用中收集两条查询的 `console.log` 和 `text` 输出，两个编号均正确。[报告专项](runs/report.jsonl)第一次报告长 752 个 Unicode 字符，整篇直接返回。第二次加长到 1,588 字符，主控用目录返回的偏移量 512 读取“复核批号”一节，答对 `XB-39470`。两次判分分别记录取号和分节取号，只有第二次验证了分节索引。这三次专项单列。
4. 共保留 17 条运行记录，其中正式配对 10 条、早期试跑 4 条、专项 3 条。归档删除了临时会话、请求和成员 ID 以及窗口上报时间，保留原始合成回答、工具顺序、计量和失败。加入 `phase` 和报告覆盖标记便于区分。五对来自三个固定场景，只覆盖这些题目的事实准确性与取证能力。

## 离线复核

在仓库根目录执行。校验程序逐项核对回答、引用、角色并发、模型回执、可用的时间线统计和专项结果。输出包括分场景用量与总量。

```sh
trial=packages/harness/experiments/2026-12-11-muse-direct
(cd "$trial" && shasum -a 256 -c SHA256SUMS)
node "$trial/verify.mjs"
```

## 真实模型复跑

准备两个已安装依赖的独立检出目录，将 `BASE_CHECKOUT` 和 `CANDIDATE_CHECKOUT` 分别指向以上 A、B 提交。设置 `ROPPO_BENCH_STATE` 和 `ROPPO_BENCH_BACKEND`，选择已有 Muse 配置和托管凭据的本地 Roppo 状态目录与后端 ID。下面的推理会消耗模型额度。

在包含本实验的仓库根目录执行。[驱动补丁](muse.patch)只应用到临时副本，复用原基准的材料、授权和计量。它把原来分开的两个档案长度和报告专项合并为参数，移除了浏览器验收时的等待和临时登录信息导出。使用新目录保存每次输出。

```sh
trial="$PWD/packages/harness/experiments/2026-12-11-muse-direct"
bench="$(mktemp -d)"
out="$(mktemp -d)"
cp tools/benchmarks/direct-web-tokens/{model,team,long,archive,metering}.mjs "$bench/"
cp "$trial/code.mjs" "$bench/"
ln -s "$PWD/node_modules" "$bench/node_modules"
(cd "$bench" && git apply --unidiff-zero "$trial/muse.patch")

run_case() {
  local arm="$1" driver="$2" number="$3" file="$4" variant="${5:-}"
  local checkout="$BASE_CHECKOUT"
  if [ "$arm" = B ]; then checkout="$CANDIDATE_CHECKOUT"; fi
  (cd "$checkout" && node --import tsx/esm "$bench/$driver.mjs" "$arm" "$number" "$out/$file.jsonl" "$variant")
}
run_case A team 0 team
run_case B team 0 team
run_case B team 1 team
run_case A team 1 team
run_case A team 2 team
run_case B team 2 team
run_case A long 2 long
run_case B long 2 long
run_case B long 2 extended twelve
run_case A long 2 extended twelve
run_case B code 0 code
run_case B team 1 report report
```

复跑面向已提交实现，输出会随模型选择、缓存和服务负载变化。离线检查固定读取上面的历史记录。
