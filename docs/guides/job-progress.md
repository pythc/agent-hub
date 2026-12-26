# 按作业进展唤醒

在 Direct 会话可用的 `job_control` 中，`action: "wait"` 可以加 `until` 等待一个作业达到指定条件。省略 `until` 时保留原先的完成等待和结果读取方式。每次等待由本地宿主检查已保存的进展，期间不会为轮询发出模型请求。Agent 自行决定是否继续等待、读取证据、停止作业或分派复核。

| 条件 | 作业 | 命中依据 | 读取原文 |
| --- | --- | --- | --- |
| `checkpoint` | 当前 Agent 启动的子任务 | 已保存的 `report_checkpoint` | `action: "report"` 携带同一个 `id` 和返回的 `after` |
| `failure` | 命令 | 一整行 JSON，顶层 `status` 为 `"failed"` | `action: "read"` 使用返回的 `offset` |
| `text:READY` | 命令 | 区分大小写的字面字符串 `READY`，最多 160 个 UTF-16 代码单元 | `action: "read"` 使用返回的 `offset` |

## 查看固定版本

等待一次子任务进展。把示例中的 `child-id` 替换为实际作业 ID。

```json
{"action":"wait","id":"child-id","until":"checkpoint","yieldMs":30000}
```

假设返回的 `revision` 为 2，`first` 为 1，`count` 为 2，表示当前已有两条检查点。用返回的 `after` 值读取截至第二条的报告，即使子任务随后又发布了新内容，也能复核同一份记录。省略 `after` 的 `report` 仍读取最新报告。用同一个游标继续等待第三条或完成。

```json
{"action":"report","id":"child-id","after":"<上次返回的 after>","offset":0,"limit":1024}
```

```json
{"action":"wait","id":"child-id","until":"checkpoint","after":"<上次返回的 after>","yieldMs":30000}
```

检查点固定的是子任务提交的报告文字。外部文件的内容仍需通过对应版本引用核实。访问授权和记录留存规则继续生效。接收中间通知不会把最终交付标记为已读。

## 命令输出与用量

```json
{"action":"wait","id":"job-id","until":"failure","yieldMs":60000}
```

命令可以输出 `{"status":"failed","id":"sample-2"}` 并及时换行、刷新日志。运行中仅匹配完整行，结束时也接受最后一条未换行记录。非 JSON、嵌套状态、超过 8192 个 UTF-16 代码单元的行会被忽略。进程退出失败的 `reason` 是 `failed`，样本失败为 `failure`。如需等待其他标记，使用 `text:` 后接字面量。

通知只带作业状态、位置、游标、合并计数等元数据。`offset` 指向本批第一次命中，`revision` 对应可安全续读的 UTF-16 位置。跨块、跨超时的半行或部分标记会保留给后续等待。只扫描宿主保留的输出，超出日志容量的部分无法匹配，终态可通过 `droppedBytes` 识别截断。

- `yieldMs` 默认 5000 毫秒，上限 120000 毫秒。超时返回 `reason: "timeout"` 和游标，作业继续运行。模型若自行频繁重发短等待，仍会产生调用费用。
- 同一批已有的命中会合并。`after` 与作业、条件绑定，省略它会从头匹配。游标不授予访问权限。
- 终态也会结束等待。以 `state` 判断作业是否仍在运行，完成时可能同时发现新的命中。取消本次工具调用会释放等待，显式停止作业仍使用 `action: "stop"`。
- 等待仅在本次工具调用期间有效。宿主重启后可以在原记录仍可访问时由 Agent 再次传入游标。工具不会自动创建持久订阅。

## 嵌入 Harness

`@roppo/harness` 导出 `jobCheckpointProgress(id, revision, after?)`、`jobProgressPosition(id, until, after?)` 和 `JobOutputProgress`。对每次等待创建 `new JobOutputProgress(id, until, after)`，从同一追加式输出的起点按顺序调用 `append(decodedChunk, final)`，读取到当前末尾后用 `snapshot()` 获取合并结果。一次等待内只需追加新增部分。宿主负责所有权、授权复验、超时、取消、终态判定和原记录读取。
