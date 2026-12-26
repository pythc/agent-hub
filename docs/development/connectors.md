# Connector Manager 接入

Connector Manager 与 Harness 运行时边界独立，随同一个 npm 包交付。接应用时，宿主提供用户、账号、凭据、动作范围和审批决定；Manager 把已授权动作绑定到任务；Harness 校验参数、执行审批、调度调用并记录结果。Roppo 继续负责对话、工单、出站投递和用户交互。

| 代码入口 | 负责的事情 |
| --- | --- |
| `packages/harness/src/connectors` | 原生动作注册、MCP 生命周期、主体和资源绑定、子任务收窄、授权范围内的并发读合并 |
| `packages/harness/src/tools`、`runtime/tool-surface.ts` | 任务目录、按需发现与描述、脚本执行和结果分页 |
| `runtime/tool-program.ts`、`runtime/result-store.ts` | 脚本子调用的预算与回执、受授权约束的结果原件 |
| `src/direct-connectors.ts`、`src/direct-mcp.ts` | 为普通会话主任务和临时助手绑定账号、连接与具体读请求 |
| `src/direct-tool-surface.ts`、`src/connector-records.ts` | 将模型工具和结果存储接到宿主的身份、Chat 审批与 SQLite 回执 |
| `src/host-mcp-sessions.ts` | 管理界面检查连接、账号设置及宿主托管调用，共用 Harness 的 MCP 协议实现 |
| `plugins/feishu/feishu.ts` | 已准入消息、原会话目标检查、回复幂等键及服务商回执 |

## 普通会话的连接器调度

Direct API 和原生 Codex 在同一批调用中，默认允许相邻、独立的 `connector_tool_call` 读取共享执行位置。MCP 工具必须在当前授权连接的 `allowedTools` 和 `readOnlyTools` 中。MCP 服务端的 `readOnlyHint` 不能代替宿主授权。已连接应用沿用宿主的动作定义和授权版本。仅为可独立执行的读取授予相应权限。

SDK 在分组和排队后复核资格。执行时宿主继续检查授权、连接绑定、实际工具契约和参数。绑定变化时拒绝原先排队的读取。重复的 `requestId` 分组执行，写入、审批和 `arguments.watch === true` 保留原有顺序。SDK 的 `effect`、回执和中断重放策略仍分别由原有契约决定。并发成功不代表可以在故障后自动重放。

将 `execution.direct.parallelConnectorReads` 设为 `false` 并重新加载实例，可恢复普通连接器调用的原有调度。`code_mode` 内部调度和审计计时保持可用。回退到不识别此配置的旧版本前，请删除该字段。

### 分段计时

在 `harnessAudit.toolTimings` 中按 `callId` 查看顶层调用。时间是相对本次激活起点的单调毫秒偏移，只在同一次激活内相减。计时行仅包含调用 ID 和时间。未经过或无法观测的阶段会缺省，进程中断可能丢失尚未保存的末尾时间。

| 字段 | 观测点 |
| --- | --- |
| `arrivedAtMs`、`responseAtMs` | Responses 流中同 ID 的完整调用到达、API 接受模型响应。原生路径只记录回调到达。未接纳的响应不会启动工具 |
| `queuedAtMs`、`admittedAtMs` | 适配器向 SDK 提交该批调用、SDK 记录工具开始事件。间隔包括前序屏障和校验 |
| `invokedAtMs`、`hostStartAtMs`、`returnedAtMs` | 调用宿主回调、进入 Runtime 执行位置、宿主回调返回或抛错 |
| `receiptAtMs`、`handoffAtMs` | 审计收到 SDK 终态事件、结果写入 API 请求历史或交回原生回调。前者不测量磁盘刷写完成时刻 |
| `nextInferenceAtMs` | API 适配器准备发起下一次主推理。原生模型的下一次网络请求不可见 |

## 本地复现

从仓库根目录运行。第一项测试覆盖连接、授权和子任务隔离，第二项使用确定性数据比较读取策略。

```sh
npm run build:harness
node --test packages/harness/test/connector-manager.test.mjs
node packages/harness/bench/connectors.mjs --offline
```

从[最小可执行用例](../../packages/harness/test/connector-manager.test.mjs)复制一个只读动作，在宿主绑定真实主体、连接版本、操作与资源范围。为动作定义参数 schema 和读写效果，验证未授权、凭据撤销、结果分页与重复调用，再增加写操作。

写入要绑定审批与操作 ID。已确认的写入复用回执，结果不明时先向服务端对账。Webhook 需在接入层校验来源、签名与重复投递，再交给工作流。测试可从 [GitHub](../../tests/github-connector.spec.ts) 和 [Linear 工作流](../../tests/personal-workflows.spec.ts) 开始。

普通会话中的 MCP 读取和转授权配置见[应用接入](../guides/connectors.md)。
