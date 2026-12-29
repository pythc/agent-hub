# Roppo Research MCP

项目实验记录服务，按需接入。一个 stdio 进程连接一个 SQLite 项目库。0.3 版支持研究问题、证据笔记、候选版本、宿主归档、记录查询和可选的文件交付。它不会运行命令、打开证据路径、调用模型、修改团队模板、给方案打分或决定下一步。没有自动发现或自动写入。

## 启动

需要 Node.js 22.19 或更新版本，建议 Node.js 24。使用 Node 内置 TypeScript 支持和 SQLite。完整 Roppo 源码已安装根依赖时可以直接运行。独立使用时在本目录执行 `npm ci --ignore-scripts --no-audit`。

以下命令在本目录执行，使用已存在的私有目录，数据库路径须为绝对路径。项目库应放在执行器工作副本和版本库之外。

```sh
node cli.ts init /absolute/path/to/project.sqlite "Project name"
node cli.ts serve /absolute/path/to/project.sqlite
```

`init` 只创建新文件，已有文件不会被覆盖。`serve` 由 MCP 客户端启动，等待标准输入的协议消息。只读接入使用 `serve /absolute/path/to/project.sqlite --read-only`，只发布两个读工具，同时以 SQLite 只读方式打开数据库。

## 接入 Direct

### 推荐方式 · 在科研模板中使用项目库

[自主实验与复核模板](../../examples/teams/roppo-research-exploration.yaml) 和[科研六人组](../../examples/teams/research-publication-team.yaml)均声明了 `research` 能力。宿主只在匹配的 Direct 项目会话中列出获准的工具名称和用途。需要参数时由模型自行查找具体工具。加载模板不启动实验、不登记结果，也不要求读库或写库。配置只说明已授权，实际调用才能确认服务可用。没有匹配连接时仍可用项目文件。

六人组使用同一份项目配置示例时，把 `toolConnections.research.directProject.template` 设为 `research-publication-team`。原配置中的 `roppo-research-exploration` 只匹配自主实验与复核模板。两份模板需要并行连接时，请分别设置连接 ID 与对应的项目授权。模板没有权力选定数据库。六人组的角色技能见[团队指南](../../docs/guides/teams.md)。

1. 为每个项目创建独立的数据库。按下文安装两份角色技能。将 [项目配置片段](project.example.json) 合入宿主配置，保留其他连接和授权。替换 Node、cli.ts 和库文件的绝对路径。连接 ID 可改为项目独有名称，保持与 `execution.direct.toolConnections` 中的 ID 一致。
2. 设置 `directProject.sourceId` 为本地来源 ID，`cwd` 为该来源项目根的规范绝对路径（可在项目根执行 `pwd -P`），`owner` 为会话所有者标识。保持 `template` 与 `capability` 分别对应模板 ID 和模板声明的能力。模板中不写启动命令、数据库路径或授权范围。模型不能通过工具参数选择数据库。
3. 在匹配项目中新建 Direct 会话，在首条消息加载新版模板。已加载的旧模板保留原快照。确认 Direct 允许 `connector_tool_search` 和 `connector_tool_call`。可在测试项目查询 `research_read` 的 summary，核对项目 ID。只读接入还需给服务传入 `--read-only`，并把 `allowedTools` 缩减为 `research_read` 和 `research_compare`。保留现有审批规则及空的 `assistantReadTools`。
4. 另一个项目使用单独的连接 ID、来源、规范路径与数据库文件。宿主同时检查当前授权和本轮授权、会话所有者、项目、来源、模板与能力。多个匹配同一能力的连接均不提供。项目连接不供通用 Worker 或独立工作流使用。模板 ID 只用于匹配，用户可以自行编写同 ID 模板，授权边界由宿主和会话身份决定。服务进程仍依赖宿主文件权限，管理员应避免两个连接指向同一项目库。

**从旧配置迁移**　[通用 Direct 片段](direct.example.json) 保留原有跨会话语义，适合单独测试。已有通用连接不会被自动收窄。迁移时先撤销指向同一库的通用授权，为已有连接补全 `directProject` 后按项目重新授权，检查生效配置和持久化的连接覆盖项。不要同时保留能访问同一库的通用连接。

**停用和回退**　先从 Direct 授权列表移除连接或禁用它，再停用服务。回退到不支持新字段的版本时移除整个项目连接及相应授权并使用旧模板，保留数据库。仅删除 `directProject` 会让仍获授权的连接恢复通用可见性。

| 连接方式 | 发布工具 | 文件交付 |
|---|---:|---|
| 未接入 | 0 | 关闭，现有团队和通用 Harness 均保持原样 |
| `serve DB --read-only` | 2 | 关闭 |
| `serve DB` | 8 | 关闭，允许登记问题、笔记、候选和实验 |
| `serve DB --restore-root ABS_DIR` | 9 | 仅在预先建好的私有目录交付，Direct 还需在 allowedTools 显式加入 research_restore |

## 工具

| 名称 | 规则 |
|---|---|
| research_trial | 一次写入协议、候选和实测记录，任一项失败则整笔回滚。需单独列入允许工具 |
| research_idea | 追加一个研究问题或假设。可选 parent_id 关联已有问题 |
| research_note | 保存解释、反例或选择依据。可关联问题、引用原始记录、修订旧笔记 |
| research_candidate | 追加不可变候选。可关联已归档的快照、多个来源候选及已有的实验记录 |
| research_restore | 按候选 ID 交付文件并回读校验。仅在宿主指定交付目录后可用 |
| research_protocol | 写入数据集、划分、评估器、指标、单位、优劣方向和控制条件。条件变化时可以用 previous_id 关联旧协议 |
| research_run | 追加一次测量、观察、中断或无效结果。保留事实、证据引用和可选资源消耗。只有 measured 接受数值且必须关联协议 |
| research_read | summary 按最新记录在前返回摘要。detail 按 id 或 request_id 读取原文。related 按 id 查询直接关联的前后记录。handoffs 给出候选交接，changes 只读追踪更正与修订。普通列表用 next_cursor 续页 |
| research_compare | 同一协议下，未被修正且有测量值的记录返回 delta，计算方式为目标值减参考值。保留单位、方向、原始值与差异字段。支持一次指定多条记录 |

**示例参数**　先登记协议。将后续示例中的 P-ID、R-A、R-B 替换成实际回执标识。

```json
{"request_id":"study1-protocol","dataset":"Nova-v1","split":"dev-a","evaluator":"MAE-v2","metric":"MAE","unit":"秒","direction":"minimize","conditions":"固定种子 19，单线程"}
```

每条实验记录是一笔独立写入。

```json
{"request_id":"study1-A","protocol_id":"P-ID","outcome":"measured","value":2.75,"observation":"Orion 基线","evidence":["a.log"],"resources":[{"name":"wall_time","value":16,"unit":"s","source":"timer"}]}
```

```json
{"request_id":"study1-B","protocol_id":"P-ID","outcome":"measured","value":2.31,"observation":"Vega","evidence":["b.log"]}
```

```json
{"request_id":"study1-C","outcome":"interrupted","observation":"连接断开，远端状态未知","evidence":["J-491"]}
```

比较和续接查询分别使用以下参数。

```json
{"reference_id":"R-A","run_ids":["R-B"]}
```

```json
{"view":"summary","kind":"run","limit":10}
```

```json
{"view":"detail","request_id":"study1-B"}
```

- `request_id` 是项目级写入键，和 Direct 的外层请求编号各自独立。每次新写入选择未用过的编号。相同键和相同内容重发返回原回执及 replayed，内容不同则报冲突。丢失回执时先按键查询。新键即新写入，不会仅凭结果文本去重。
- 真实的再次运行用 `prior_run_id` 关联上次尝试。更正误录时用新键、完整新记录和 `corrects_id` 指向当前记录。旧记录仍可查询，带有 `corrected_by`。错误更正要沿最新记录继续追加。协议有新版时旧版的测量仍可在旧版内对照。
- `observed` 记录定性观察，`interrupted` 记录中断，`invalid` 记录无效尝试。三者均省略 value，0 是有效数字。资源按来源记载，证据路径不会被自动读取或验证。引用仅代表登记人的陈述。
- 对照结果的 `reasons` 可能包括 `superseded`、`unmeasured`、`different_protocol` 和 `numeric_overflow`。此时 delta 为 null。不同协议即使字段看似相同也分别展示。相同协议仅表示登记关系一致，不证明数据无泄漏或结果显著。数字用 JavaScript 双精度表示，按原单位保存，可能出现浮点尾差。模型可以不使用对照工具，服务不选择获胜方案。

## 研究问题与正反证据

下面是彼此独立的工具参数示例。把占位符替换为实际记录 ID。项目级笔记可省略 idea_id，按需登记问题即可。服务不会根据笔记启动实验、自动改变结论或写入个人记忆。

用 research_idea 保存问题。子问题可填 parent_id。新 research_run 可传 idea_id，已有运行可以直接在笔记中引用。

```json
{"request_id":"study1-question","statement":"Vega 是否降低预测误差？"}
```

用 research_note 登记解释。evidence_ids 接受同一项目内 1–50 个不同的运行、协议、候选或快照标识。问题和笔记不能替代原始证据。引用关系只表示记录人采用了这份材料。

```json
{"request_id":"study1-note","idea_id":"I-ID","interpretation":"Vega 本次 MAE 比 Orion 低 0.44 秒。","evidence_ids":["R-A","R-B"],"limits":"单次测量，未验证稳定性。"}
```

通过 research_read 的 related 查询问题、笔记与证据的双向直接关联，也可按 kind 筛选。间接关联可按标识继续查询。detail 查看完整解释、适用范围和引用。摘要的 corrected_evidence 列出被更正的原测量及其直接更正记录，后续更正可继续沿 corrected_by 查阅。即使在新笔记中主动讨论了错误记录，也会保留该提示。

```json
{"view":"related","id":"I-ID","kind":"note"}
```

发现抄录错误，可先用 research_run 的 corrects_id 追加更正。下面的示例假设 R-FIX 更正了 R-B。另写笔记时，省略 supersedes_id 可并列保留不同解读。明确修订时，使用同一问题或同一项目范围的最新笔记 ID。旧笔记显示 superseded_by，正文和证据不会被改写。遇到并发修订冲突时先阅读已写入的版本。

```json
{"request_id":"study1-revision","idea_id":"I-ID","supersedes_id":"N-ID","interpretation":"原测量已更正，撤回原差值。","evidence_ids":["R-A","R-B","R-FIX"]}
```

## 可选团队与技能

普通问答或单纯查询实验库时，可单独接入 MCP。载入模板会同时引入团队角色与探索技能，宿主启用待办工具时还会提示维护待办，简单任务也可能产生额外调用。要使用模板，可在仓库根目录执行以下命令，生成仅含两份技能的配置片段。将内容合并到测试实例的 prompts.skills，保留其他键。宿主也可通过已有的技能目录按名称唯一解析它们。缺少绑定的技能会导致相应角色无法加载。单独复制 YAML 不会安装技能。

```sh
node --input-type=module <<'JS'
import {readFileSync} from 'node:fs'
const names = ['roppo-research-explore','roppo-research-check']
const skills = Object.fromEntries(names.map(name =>
  [name,readFileSync('examples/skills/'+name+'/SKILL.md','utf8')]))
console.log(JSON.stringify({prompts:{skills}},null,2))
JS
```

在新的普通会话加载 [自主实验与复核模板](../../examples/teams/roppo-research-exploration.yaml)。负责人可独自工作，执行者和复核者按需使用。没有 MCP 时可直接分析用户提供的文件。模板不改变宿主授权，示例连接的 assistantReadTools 为空。只读任务可选只读连接，避免把写入权限交给助手。撤回研究连接或改用不加载该模板的新会话即可分别停用。

## 候选交接与对照摘要

[自主实验与复核模板](../../examples/teams/roppo-research-exploration.yaml) 通过 `artifactReports: true` 为成员提供可选的结构化检查点。成员也可直接答复。下面是一次 `report_checkpoint` 输入。

```json
{"report":"在 dev-a 上 MAE 为 2.31 秒","artifact":{"version_ref":"vega-v2","baseline_ref":"orion-v1","conditions":"固定种子 19，单线程"},"sources":["dev-a.log"],"unresolved":"还没有独立复跑"}
```

父级沿现有授权读取 `job/<任务 ID>/report`。报告里以 `reportedArtifact` 标记成员自报的版本信息，与报告、来源和疑点一起保存。相同结论对应不同版本时会保留两条。宿主不从中执行命令、打开路径、判断版本已验证或写入项目库。项目库不可用时仍能按原报告路径交接。

负责人可核对工作区版本、协议和实际输出后，自行决定是否用现有工具登记候选和运行。若要保留判断，用 `research_note` 将解释与既有运行关联。下面的标识均需替换为同一项目中的实际 ID。

```json
{"request_id":"vega-dev-1","interpretation":"本次 Vega 误差较低，另一种子未复现","handoff":{"candidate_id":"C-Vega","run_id":"R-Vega","reference_id":"R-Orion","counterexample_ids":["R-OtherSeed"],"report_ref":"job/worker-id/report"},"limits":"只有一次同条件比较"}
```

- `run_id` 必须属于指定候选。可选的 `reference_id` 指向已关联候选的基线运行。用候选的 `run_ids` 事后绑定的版本也能查询。反例用最多 12 个其他运行 ID。上述运行不得重复。
- 服务自动把目标和基线的候选、所有上述运行及其协议加入证据链接。也可补充 `evidence_ids`，合计最多 50 个不同的引用。普通笔记仍需要 `evidence_ids`。记录由同一事务提交，重试使用原请求键和内容。
- `report_ref` 只记录出处，既不授予报告访问权，也不能证明运行对应那份报告。控制条件、对照公平性和结论仍需独立判断。可用 `supersedes_id` 修订，或保留不同解释。

用 `research_read` 的以下参数读对照摘要。省略 id 查询所有交接，也可用笔记、问题、候选、协议或直接引用的证据 ID 过滤。默认每页 5 条，最多 10 条，按新到旧排列。可用 `next_cursor` 继续。摘要可能截短长字段，精确复核用 detail。

```json
{"view":"handoffs","id":"C-Vega","limit":3}
```

`delta` 沿用目标值减基线值的口径。省略基线时只显示目标。双方都未提供样本表时可显示总量差，`paired.reason` 为 `missing_cases`。单侧有表、样本缺失或含失败配对时标记 `partial_coverage` 并隐藏总量差，保留覆盖情况。协议不同、未测量或超出数值范围时也不显示差值。被修订的笔记及直接证据被更正的笔记会标出原因，停止展示旧差值和配对统计，原文与原测量仍可查。原有 `research_compare` 继续按协议展示原始比较，不受笔记修订影响。

### 一次核对已更正的交接

将交接笔记本身的 ID 传给 `research_read`。如果主测量或基线已被更正，且该笔记尚未被修订，返回记录会附带 `current`。无需传 `watch`。不指定 ID 或按候选、实验、问题、协议筛选时仍只给原摘要。

```json
{"view":"handoffs","id":"N-Vega"}
```

同一数据库快照中，外层 `candidate`、`reference` 和原解释保持原样，外层 `delta` 仍为 null。假设目标从 89% 更正为 93%，又更正为 79%，基线仍为 84%，以下是附加的 `current` 示例。

```json
{"candidate":{"run_id":"R-last","value":79,"via":["R-intermediate"]},"reference":{"run_id":"R-base","value":84},"protocol_id":"P-accuracy","metric":"accuracy","unit":"%","direction":"maximize","delta":-5,"reasons":[]}
```

- 从外层各自的 `run_id` 沿明确的 `corrects_id` 更正关系查到两侧终点。独立重试不参与替换。`via` 最多展示前四个中间记录，`omitted` 为未展示的中间记录数。需要完整路径时可用 `detail` 沿 `corrected_by` 查看。每侧最多追踪 128 次更正。超出时返回 `chain_limit` 和对应的 `candidate_next` 或 `reference_next`，不将中途结果当作终点。
- `current.delta` 只描述两侧当前测量，沿用上述覆盖与可比性规则。缺少基线时只展示目标，差值为空。两侧追溯至同一运行、候选绑定改变或缺失、协议发生变动、其他直接证据也已被更正时，差值也为空，原因见 `current.reasons`。如果笔记本身已被修订，请根据 `superseded_by` 查阅新版，旧笔记不再附带 `current`。
- 此读取不写入笔记，不作排名，也不改变关注范围。仍可按 ID 独立检查原始测量、反例和评估条件。看到更新后的数值不代表已复现实验或认可原结论。

**兼容性**　没有新增连接权限、工具名或数据库表。旧库直接打开。启用新模板时需同时更新 Direct 和研究 MCP。已有会话保留各自的模板快照。回退到旧程序时使用旧模板或移除 `artifactReports` 及扩展字段提示。旧服务无法生成交接摘要，可按普通笔记查询已保存的解释和证据。

## 跟踪已读证据的更正

适用于多个会话或研究员共享同一个项目。旧交接的位置不会因测量更正而移到列表顶部。需要跟进某项结论时，在 `research_read` 的 detail、handoffs 或 `research_compare` 中加 `watch: true`。下例跟进一次候选交接。

```json
{"view":"handoffs","id":"C-Vega","watch":true}
```

返回的 `changeWatch` 含 `source`、`ids` 和 `cursor`。它与原始结果来自同一数据库读快照。source 为当前项目 ID。handoffs 只包含当前页仍有效的笔记，detail 可跟踪单个实验、候选或笔记，compare 跟踪未被更正的参考与样本运行。没有符合条件的记录时省略 changeWatch。已失效的原记录仍可读，可沿 `corrected_by`、`corrected_evidence` 或 `superseded_by` 取替代记录。普通查询省略 watch 即沿用原有输出。

MCP 只提供读取位置，数据库中不写订阅，开启后台提醒还需宿主单独授权。没有提醒时也可手动用 `research_read` 查询。将下例的两个占位值替换成返回的完整 ids 数组和 cursor。

```json
{"view":"changes","ids":["N-Claim"],"cursor":"CURSOR","limit":10}
```

- `changes.events` 按更正写入顺序返回。实验的 `corrects_id` 产生 `run_corrected`，笔记的 `supersedes_id` 产生 `note_revised`。每条包含稳定事件 id、kind、被替代记录 replaced、替代记录 replacement，以及本次 ids 中受影响的子集 affected。事件只含标识和类型，需重新读取测量或交接才能确认影响。新运行、独立重试或不同解释不会自动撤销先前结果。
- 跟踪运行本身、笔记直接引用的运行或候选所绑定的运行时，会收到该运行连续更正的记录。跟踪笔记也会收到它的连续修订。候选关联的更正提示原证据有变化，不能推出候选本身被撤回。修订笔记引入新证据后，可关注新版笔记。系统不会把同协议、同祖先候选的全部运行都视为相关。
- 一次可查 1 至 64 个互异的项目内 ID。每页默认 10 条，最多 50 条。接收并保存本页后再前移至 `changes.cursor`，即使事件列表为空也要保存返回游标。若 `more` 为 true，继续用相同 ids 和新游标读取。该游标与普通列表的 `next_cursor` 不通用。
- 首次不带 cursor 时从历史重放所选记录的更正，第一页 `reset` 为 true。关注集合变动、游标对应记录缺失或数据库同位置发生分叉时同样重建。应核对所关注记录的当前状态，并按项目和事件 id 去重。跨项目游标、缺失的关注对象会报错，请先核实项目身份与读取权限。
- 只读项目支持上述查询，未新增工具、写权限或库表。回退到旧服务前先停用相应订阅并移除请求中的 watch、ids 和 changes 视图。

### 让 Direct 在下一次推理时接收更正

[项目连接示例](project.example.json) 用 `directProject.changeFeed` 指定 `research_read`。同一工具必须同时在 `allowedTools` 和 `readOnlyTools` 内。旧配置不变时只返回供调用方手动使用的游标。项目模板不能指定地址或授予权限。

- 使用匹配的项目、所有者、来源和团队。在 Direct 主会话中，只有成功的已授权只读工具调用显式传入 `watch:true`，并且结果包含 `changeWatch`，才登记关注。私有子任务、其他对话和同项目中的其他研究员不会代收。
- 如使用 Direct 工具白名单，可加入 `project_changes`。用 `{"action":"list"}` 查询本会话的关注 ID，再用 `{"action":"remove","id":"…"}` 移除。每会话最多 8 个关注集合，每集合至多 64 个对象。重复登记同一集合不会重置进度。
- 宿主在下一次已授权的主会话推理前检查变化。模型 API 也会在工具批次后检查。每个集合通常间隔至少一秒，积压分页可立即继续。已有授权的定时回合沿用原唤醒规则。单独的关注不会启动后台轮询或新模型回合。
- 输入中的 `projectChanges` 按来源合并同一批的相同事件，每批最多 8 个不同事件。`more` 表示还有待取内容，`gap` 表示旧游标已失效，`unavailable` 表示本次不能核实来源。中断后，已经落库但未确认投递的通知可重送。游标不能用作授权，撤权后停止读取和投递。重新授权同一绑定可续取。若服务契约、凭据或项目已经改变，应重新读取并关注。
- 通知只传类型和标识符。旧测量、作者解释、替代测量的数值和推荐结论不随通知传递。确认送达不证明已经查看替代证据、复验实验或采纳结论。这些分别以实际读取、实验记录和作者修订为据。是否采取行动由接收者决定。


### 回看已送达的通知

有 `project_changes` 权限的主会话在模型 API 的首次请求中收到完整事件。后续输入只保留 `projectChangeRef`。若要回看通知，可调用 `project_changes` 并传入 `{"action":"read","id":"<projectChangeRef>"}`。它返回原批次的替换关系，不推进关注游标。要看当前有效的测量值，可用原交接笔记 ID 精确查询 `research_read` 的 handoffs 视图。

- 每个会话最多保存最近 8 批已确认通知。合并批次要求每一项关注都仍有效。移除关注会清理与它有关的引用。回读时重新核对会话授权、连接绑定、服务契约和项目游标，过期或失效时可重新查阅已获授权的原记录。
- 无回读权限、来源不可用或需要重建游标时，保留原有的完整通知。只有受支持的模型 API 在接收通知后使用紧凑引用，普通消息、附件、历史工具回执与其他后端沿用原处理。
- 精确查询工具参数时可向 `connector_tool_search` 提供 connection 和 tool。Direct 会在既有预算允许时直接展示最多 4096 字节的单项说明。超出时按原机制保留结果，工具发现不授予调用权限。

## 保存候选文件

仅登记 `artifacts` 或 `evidence` 不会保存文件。宿主可选择归档明确授权的文件。模型无法通过本服务选择宿主源目录、传入归档路径或指定输出路径。以下为两种宿主接入方式，按需选用。

**Roppo 工作区**　宿主已经取得提交回执时，可调用 [stageSubmitted](workspace.ts)。它复核 changeSetId 的 submitted 标识并读取原有 WorkspaceManager 的提交快照。提交后工作副本的修改不会混入。这里只提供接口，没有自动挂钩或全局开关。

```ts
import { stageSubmitted } from './workspace.ts'
import { openProject } from './store.ts'
const store = openProject(databasePath)
try {
  const receipt = await stageSubmitted(store, manager, {
    session, changeSetId: submitted.id, checkpoint: submitted.submitted!,
    request_id: 'capture-cedar-1', label: 'Cedar',
    entries: ['code=eval.mjs','config=config.json','dependencies=deps.txt',
      'weights=weights.bin','predictions=predictions.csv','other=data-version.txt']
  }, signal)
  // receipt.id 可供候选记录作为 snapshot_id 使用
} finally { store.db.close() }
```

**独立目录**　对已固定、没有并发写入的私有目录生成清单。版本名由操作者负责核实，普通 CLI 不查询 Git 或工作区。清单放在源目录之外，避免重定向覆盖已有文件。

```sh
node cli.ts manifest /lab/frozen v1 code=eval.mjs config=config.json dependencies=deps.txt weights=weights.bin predictions=predictions.csv other=data-version.txt > /lab/cedar.json
# 核对 label、version_ref、文件范围、字节数与 SHA-256。需要时补充 change_set_id。
node cli.ts stage /lab/project.sqlite /lab/frozen /lab/cedar.json
```

清单含 1 至 1024 个相对文件路径，角色有 code、config、dependencies、predictions、weights、checkpoint、log、other。禁止链接和重复路径。文件内容按 1 MiB 分块，入库时重算大小与 SHA-256。失败回滚整笔归档。同一清单重试只返回既有回执，不重新读取源文件。同步归档占用 SQLite 写锁，大权重会增加磁盘和备份开销。宿主应隔离目录、控制容量和授权，避免正在变化或其他用户可写的目录。

**关联版本**　通过 `research_read` 查询 `{"view":"summary","kind":"snapshot"}`。以下为 `research_candidate` 的示例入参，替换快照和运行标识。版本引用和可选变更集须与快照一致。

```json
{"request_id":"register-cedar","label":"Cedar","version_ref":"v1","snapshot_id":"S-ID","run_ids":["R-A"]}
```

- 新的 `research_run` 可直接指定 `candidate_id`。同一候选可作多次实验。一个运行只能关联一个候选。绑定既有运行时请先核实对应关系，服务不推断文件与成绩之间的因果关系。
- `source_ids` 可引用多个已有候选，服务不合并代码或继承成绩。仅登记引用的候选显示 `references_only`，补存文件后可另建候选保留来源。摘要的 `archived` 表示存在归档记录，文件完整性在实际恢复时复核。
- 用 `research_read` 的 related 双向查看关联，用 detail 和快照 ID 读取文件清单。实验协议的 dataset 和 split 可标明数据版本，外部数据需另行保存。

## 恢复指定版本

可选工具 `research_restore` 接受 `{"request_id":"delivery-1","candidate_id":"C-ID"}`。也可以由宿主直接运行以下命令。

```sh
node cli.ts restore /lab/project.sqlite C-ID /lab/outbox delivery-1
# 使用回执 directory 字段的实际路径
node cli.ts verify /lab/project.sqlite C-ID /lab/outbox/delivery-HASH/files
```

交付键仅在同一项目和交付根目录内生效。每次新交付独占新目录，文件以私有权限写入，校验通过后最后写入同级 receipt.json。相同键重试会检查已有回执、文件数量和内容。冲突、损坏或写入中断时不会替换旧目录，请先检查残留，需另行恢复时换新键。单独的 verify 仅复核清单列出的文件。

这里只还原文件内容和相对路径。不保留可执行位、Git 状态或系统环境，不安装依赖，不执行文件。按需将交付复制到新工作区后独立验证。能读回预测文件、能复算预测、能复跑训练、能从检查点完整续训需要分别验证，后者还可能依赖优化器、随机状态、数据版本和环境。

## 升级、备份、恢复和停用

第一阶段和第二阶段的库都可以停写后直接升级到全新的 v3 路径。旧库原样保留，工具不会原地迁移。核对导出记录和项目标识后再切换连接。升级失败请保留原库并选另一新路径重试。

```sh
node cli.ts upgrade /lab/v2.sqlite /lab/v3.sqlite
node cli.ts export /lab/v3.sqlite > /lab/v3-review.jsonl
```

回退时停用新版服务，保留 v3 库，再用对应旧服务连接原 v1 或 v2 库。v3 的新增记录与归档不会自动同步回旧库。

```sh
node cli.ts backup /absolute/path/to/project.sqlite /absolute/path/to/new-backup.sqlite
node cli.ts export /absolute/path/to/project.sqlite > /absolute/path/to/new-export.jsonl
```

备份使用 SQLite 在线备份，校验数据库完整性、引用和项目标识。选择全新路径，仅采用成功退出的备份。导出为项目头和逐条原始记录，重定向请选不存在的新文件。JSONL 用于阅读和审计，恢复使用 SQLite 副本。SQLite 副本包含已入库的文件内容，JSONL 仅含记录与清单。纯外部引用的实际内容均不包含。恢复后应对关键候选试取文件并核对校验值。

恢复时停用原连接，从备份再执行一次 backup 写入新路径。先以只读连接核查记录、关联和回执，再切换写入端。副本保留项目 ID，避免两个副本同时作为同一项目写入端。未知数据库和不兼容版本拒绝打开。切回旧版服务时使用相应版本备份，保留原库和新记录。

停用时撤回该连接授权并停止服务，数据库保留。无需更改 Roppo 通用 Harness 或任一科研模板。

### 可选的逐例结果

research_run 仍可只记录原有测量。需要复核时，execution 支持 command、environment、parameters 和 case_evidence 字符串。引用只作记录，服务不读取路径或执行命令。candidate_id 关联不可变候选，source_ids 在候选上描述来源。cases 需要 protocol_id，每次最多 1000 行，样本 id 必须唯一。超过上限可保留原始文件引用。

```json
{"request_id":"repeat-2","protocol_id":"protocol-id","candidate_id":"candidate-id","outcome":"measured","value":8,"observation":"两条有效，一条超时","evidence":["run.log"],"execution":{"command":"evaluate","environment":"local","parameters":"seed=2","case_evidence":"rows.json"},"cases":[{"id":"a","status":"measured","value":3,"elapsed_ms":12},{"id":"b","status":"measured","value":5},{"id":"c","status":"timeout","reason":"deadline"}]}
```

在 research_compare 原参数外增加 paired=true。以目标运行相对参考运行的方向报告 wins、ties、losses，尊重协议的 minimize 或 maximize。shared 按样本 ID 交集计算，paired 仅统计两侧均 measured 的样本，failed_pairs 是交集中其余样本。only_reference、only_sample 是单侧缺失数。两侧失败数各自按全表计算。timing 只对双方均有 elapsed_ms 的有效配对求均值。失败状态可用 failed、timeout、invalid，不能给失败行填写数值。没有逐例记录时报告 missing_cases，协议不同、被更正或未测量时不配对。运行总值沿用原协议，不由样本表推断。

### 一次记录和查看局部差异

提供写权限并在 `allowedTools` 中单独加入 `research_trial` 后，模型可以用一次调用保存一组记录。原来分步登记的工具仍可用。也可将同样的 JSON 存成文件，在可信项目入口运行 `node packages/research-mcp/cli.ts record /absolute/project.sqlite /absolute/trial.json`。命令只读取明确传入的这份 JSON，里面的证据字段仅为引用。

```json
{
  "request_id": "eval-001",
  "candidate": {"label": "experiment", "version_ref": "v5"},
  "protocol": {
    "dataset": "heldout-v1", "split": "dev", "evaluator": "local-v1",
    "metric": "MAE", "unit": "ms", "direction": "minimize", "conditions": "seed 7"
  },
  "measurement": {
    "outcome": "measured", "value": 3, "observation": "两项均完成",
    "evidence": ["eval-001.log"],
    "cases": [{"id":"a","status":"measured","value":2},{"id":"b","status":"measured","value":4}]
  }
}
```

- 回执中的 `id` 指一次测量，另有 `candidate_id` 和 `protocol_id`。也可直接传已有协议 ID。协议描述及候选描述完全相同时分别复用此前通过此接口创建的记录。相同 `request_id` 只接受完全相同的重放。真正复测要用新键。用 `candidate.source_ids` 声明来源，用 `measurement.prior_run_id` 表明接续关系。纠错沿用 `research_run.corrects_id`。
- 实验接入方获得项目授权后，可把实际评测结果交给进程内的 `ResearchStore.recordEvaluation`。这个方法不对模型开放。`research_trial`、CLI 和常规手动登记显示为 `reported`。`host` 表示记录来源，不能单凭此标签认定测量正确或相互独立。
- `research_compare({reference_id, run_ids, focus: 3})` 按稳定样本 ID 配对。`focus` 取 1 至 8，自动包含覆盖情况、每版改善和退步最大的样本。正 `gain` 始终表示改善，`delta` 保留原始方向。覆盖有缺口时不报告总体 `gain`。至少两个候选时，只有所有方案均有有效测量且恰有一个超过基线，才计入该候选的 `unique_count`。例子会截短，总数独立保存。
- `context.other_host_runs` 只统计同候选 ID、同协议 ID 下未更正的其他宿主测量，给出次数和极值。若协议不一致、有更正、未测量或缺少样本表，整组 `contrasts` 为 null，逐对诊断仍保留。超出数值范围的样本差会计数并跳过。多个方案在不同样本领先不能证明实际组合会提高得分。
