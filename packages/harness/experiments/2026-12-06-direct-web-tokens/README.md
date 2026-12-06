# Direct 网页证据、缓存与多 Agent 续接

2026-12-06 · 普通 Chat 和 Direct 工具层 · OpenAI Responses · gpt-6.2-sol

网页检索结果超过 3 KiB 后，模型经常需要再调用一次工具读取刚取得的原件。我们想知道直接展示证据、按批次索引旧结果、复用固定指令和合并小动作能省多少 Token，以及模型能否在后续问题里找回细节。

## 更新后的结果

| 场景与逐步记录 | 配对数 | 通过 A / B | 模型步骤 A → B | 总 Token A → B | 总量变化 | 未缓存输入 A → B | 缓存输入占比 A → B |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| [普通 Chat 团队首轮](runs/team.jsonl)和[发布复测](runs/release.jsonl) | 4 | 4 / 4 | 70 → 62 | 308,510 → 297,652 | −3.52% | 163,292 → 133,968 | 46.07% → 54.15% |
| [检索、审读与续接](runs/research.jsonl) | 36 | 36 / 36 | 225 → 177 | 714,124 → 516,999 | −27.60% | 446,086 → 289,166 | 36.58% → 43.05% |
| [六馆档案链及追问](runs/long.jsonl) | 2 | 2 / 2 | 28 → 18 | 211,387 → 95,715 | −54.72% | 76,487 → 46,684 | 63.60% → 50.76% |
| 全部完整配对 | 42 | 42 / 42 | 323 → 257 | 1,234,021 → 910,366 | −26.23% | 685,865 → 469,818 | 43.61% → 47.49% |

**发布复测出现反例。** 在同一双馆任务上，A 组用 80,459 Token，B 组用 96,798，增加 20.31%。两边均有一名主 Agent 和两名时间重叠的子 Agent，均执行 18 步。B 组两名成员从 33,227 降到 26,913，主 Agent 从 47,232 增至 69,885。成员返回后，主 Agent 又查了两次工具目录，第一次失败，随后直接读了档案。缓存占比从 54.42% 升至 60.39%，未缓存输入仍从 36,017 增至 37,776。这次保留了模型自主复核的选择。

[此前 41 对数据](../../../../tools/benchmarks/direct-web-tokens/README.md)中，三对团队总量降低 11.93%，合计降低 29.47%。加上发布复测，四对团队未缓存输入降低 17.96%，所有完整配对未缓存输入降低 31.50%。样本数量和检索占比会影响合计。一道题的多次运行并不代表多个独立研究问题。长任务只测了一个目录，改写历史会影响前缀命中。这里的 Token 变化不能直接换算成账单，也无法证明开放网络研究和自由写作的质量不变。

## 构建与运行条件

- A 使用 `2009716681befdbc5a96fc3a302ce6e4e57dca1a`。发布复测 B 使用 `0e431739fc3f0ba26313d7fc4a267c77625b5179`。先跑 A，再跑 B，使用同一份[模拟只读 MCP 档案](../../../../tools/benchmarks/direct-web-tokens/archive.mjs)，主 Agent 自行决定是否启用成员。最终答案核对两馆新旧数值、合计、统计范围和精确段落编号。
- 首轮 B 在开发过程中分别冻结为 [candidate](snapshots/candidate.patch)、[candidate-final](snapshots/candidate-final.patch) 和 [verified](snapshots/verified.patch)。每条记录的 build 标明版本。三个补丁分别以实现提交为起点，还原当时被测源码。首轮测试未冻结的预跑标为 pilot-unfrozen，未用于正式比较。没有把早期数据改记成最终提交上的测试。
- B 同时改变了网页直返、摘要视图与原件回读、历史索引、固定 developer 消息、Todo 提示和 Code Mode 可用性。上限 12 KiB，历史索引通常保留最近两份，累计六份后按四份一组处理。完整回读和指定精读的资料不做这种替换。没有强制委派或自动更新 Todo。短题未观察到 Code Mode 调用，两组各写入 90 次 Todo，不能单独归因。
- Node.js 24.15.0。模型来自已登录的 Roppo 订阅，后端未提供可固定的权重版本。每次模型激活上限 24 步、45 次工具调用、240 秒。短题按 0、3、6、9、1、4、7、10、2、5、8、11 排列，三次重复分别加 0、12、24。每轮最多三对并发，顺序按位置与轮次交替。复测沿用同一题目，服务端缓存未手动清理。
- 普通 Chat 测试经过临时 Runtime 和 MCP 服务。短题与长题经过 Direct 工具层和真实 ApiModel，网页由内存夹具提供。短题核对勘误值、旧值、口径、理由、出处和续接计算。长题第一次核对六项数字、六个引文和合计，追问核对第二馆第 11 段批号及标识。两个 B 样本分别选用普通和 focused 续接，线上请求里分别观察到 4 和 6 项索引。
- [另存的 11 条记录](runs/other.jsonl)保留预跑、历史索引调试、早期构建、网络失败及成员重试。一次短题 B 已上报 1,593 Token 后网络中断，另有一步缺失。一次团队 A 最终答对，但一个子 Agent 重试时缺少一步。两者仅对同题缺失侧补跑。未完整计量的 total 为 null，observedTotal 仅包含已上报值，未计入完整样本。以已知消耗作敏感性检查时，短题含失败开销降低 27.38%，原三对团队保留缺失记录时已知用量降低 9.57%。
- 模型快照按步骤 ID 合并，归档去掉了会话和请求 ID。每步总量为输入加输出，未缓存输入为输入减缓存输入，命中占比按输入加权。时间单位为毫秒。记录保留合成答案、工具顺序和计量，不含生产聊天、用户模板或凭据。

## 复算与复跑

在仓库根目录执行以下命令。离线核对会检查原始答案、角色并发、每步用量、样本配对和[汇总文件](../../../../tools/benchmarks/direct-web-tokens/results.json)，不调用模型。汇总文件中的 all 和 team 保留首轮数值，updatedAll 和 updatedTeam 包括新增复测。

```sh
trial=packages/harness/experiments/2026-12-06-direct-web-tokens
(cd "$trial" && shasum -a 256 -c SHA256SUMS)
node "$trial/verify.mjs"
```

真实推理会消耗额度。按[驱动说明](../../../../tools/benchmarks/direct-web-tokens/README.md)显式设置状态目录和订阅后端，先在当前仓库记录脚本绝对路径，再分别进入已安装依赖的可信 A、B 检出目录。复测编号为 3，每次写入新输出目录。

```sh
BENCH="$PWD/tools/benchmarks/direct-web-tokens"
OUT="$(mktemp -d)"
(cd "$BASE_CHECKOUT" && node --import tsx/esm "$BENCH/team.mjs" A 3 "$OUT/team.jsonl")
(cd "$CANDIDATE_CHECKOUT" && node --import tsx/esm "$BENCH/team.mjs" B 3 "$OUT/team.jsonl")
```

如需还原开发期样本，在 0e43173 的独立干净检出目录中执行以下命令，TRIAL 指向本归档的绝对路径。每个版本从该提交单独还原。

```sh
build=verified
git apply --unidiff-zero "$TRIAL/snapshots/$build.patch"
shasum -a 256 -c "$TRIAL/snapshots/$build.sha256"
```
