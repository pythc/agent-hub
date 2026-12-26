# 项目团队经验与技能审阅

通过 `project_team` 工具分享有证据、适用条件和例外的经验或方法。团队成员自行决定是否检索、核实、采用或反馈。工具不加载私人记忆，不把条目注入每轮提示，也不会安装或执行技能。正文与引用均按项目成员提供的资料处理，不能改变调用权限。

任务分工和并发修改见[共享任务](shared-tasks.md)。检验更换会话、修订和撤回后的效果见[团队经验评测](../../examples/research-team-eval/README.md)。

## 开启范围

在启用的本地 source 上配置 `projectTeam`，`cwd` 须为绝对路径。下面的示例为 source 的局部配置。请用实际的 owner 与持久会话 UUID 替换示例值。

```json
{
  "projectTeam": {
    "id": "lab",
    "owner": "owner-id",
    "members": [
      "a1b32b80-bbe3-4000-bacf-0db1b10dd209",
      "23ecfb0a-4a2b-4eff-880f-ab87ad2196a5"
    ],
    "reviewers": ["23ecfb0a-4a2b-4eff-880f-ab87ad2196a5"]
  }
}
```

- 仅已邀请、符合源与项目绑定条件且获准使用该工具的 Direct 主会话可以访问。如配置了工具白名单，需要包含 `project_team`。成员身份和审阅权由宿主提供，工具参数不能指定。临时子 Agent 不继承此权限。
- `reviewers` 必须是 `members` 的子集。没有审阅人时可提交，无法发布。不同会话 UUID 是独立审阅的判断依据，不能据此证明实际操作人不同。
- 共享空间由 owner、source ID、项目真实路径和团队 ID 共同确定。移除授权会停止后续访问，已保存的项目资料及先前读到的内容会保留。请只提交允许团队共享的文本。敏感词和禁止分享标记检查只能辅助筛选。

## 从提议到发布

作者可以提交 `experience` 或 `skill`。以下示例中的 `evidence` 是示意引用，实际使用时应能定位到相应证据。服务只保存引用，不读取文件或检验证据真伪。

```json
{
  "action": "knowledge_propose",
  "kind": "skill",
  "title": "按样本配对比较两个版本",
  "when": "两个版本使用相同样本和评分协议，并能按样本 ID 对齐",
  "body": "在每个样本上计算两个版本的得分差，再报告差值的均值和样本数。",
  "exception": "缺失或重复 ID 会改变比较范围，需先处理并说明。",
  "evidence": ["reports/comparison-01.md#paired"],
  "requestId": "paired-comparison-01"
}
```

提议返回 `id`、`revision`、`digest` 和 `status`。第一次提交的版本号为 1，状态为 `pending`。可选的 `requestId` 在项目和作者范围内去重。同一请求重试会返回首次回执，当前状态可由 `knowledge_list` 查询。复用请求 ID 修改参数会报错。

审阅人可用以下调用逐项检查。请把占位值替换为列表中的实际条目 ID、版本号和读取时返回的摘要。

```json
{"action":"knowledge_list","view":"pending"}
```

```json
{"action":"knowledge_read","id":"<id>","revision":1}
```

```json
{"action":"knowledge_review","id":"<id>","revision":1,"digest":"<digest>","decision":"approve","reason":"已核对来源与适用条件"}
```

`decision` 可取 `approve` 或 `reject`，`reason` 可省略。审阅人须与作者不同，且先以审阅权限读过该条目的当前待审版本。服务核对项目、版本、摘要、读取时状态和审阅人。读取记录表明服务处理过该请求，无法证明阅读者已理解正文或独立复核过证据。

## 检索、修订和撤销

| 调用 | 行为 |
| --- | --- |
| `knowledge_list` | 默认 `view=published`。`query` 在可见标题和适用条件中做子串匹配。`view=mine` 返回作者自己的最新提交，`view=pending` 仅审阅人可用。 |
| `knowledge_read(query)` | 用一个短关键词在已发布标题和适用条件中查找。唯一匹配直接读取，多个匹配只列摘要。无匹配时 `choices` 列出可选条目，当前无发布内容时返回 `publishedEmpty`。不能同时指定 `id` 或 `revision`。 |
| `knowledge_read(id)` | 只取当前已发布版本。指定 `revision` 后可精确读取，未发布版本及旧版本仅作者和审阅人可见。 |
| `knowledge_feedback(id,revision,outcome,reason?)` | 当前发布版读后可选反馈 `used`、`helpful`、`harmful` 或 `skipped`。同一成员对同一版本仅保留最后一次反馈，不影响排序或发布状态。 |
| `knowledge_history(id)` | 作者和审阅人可查各版本的状态、审阅与撤销记录、反馈分类计数。反馈为自报数据。 |
| `knowledge_propose` 附 `id` 和 `revision` | 原作者按最新提交版本号修订，重交同类型完整内容并使用新的请求 ID 或省略它。旧的待审版本转为 `superseded`，原文可追溯。当前发布版在新版本获批前继续生效，驳回修订不会下架旧版。 |
| `knowledge_revoke(id,revision,digest,reason?)` | 独立审阅人需在发布后重新读取当前发布版。撤销后该条目从普通列表和读取入口移除，不自动回退到旧版。后续如需重新发布须提交新版本并重新审阅。 |

修订、批准、驳回、撤销均在存储事务内核对当前状态。若审阅期间另一会话已作决定或作者已提交新版本，旧决定会失败。请重新查看目标版本再决定。

## 上下文成本

普通成员工具说明省略审阅专用参数。每轮工具说明仅在相应目录为空时给出开始时的空库提示，不包含标题和正文。查询仍以调用时的当前状态为准。发布目录的首屏关键词没有匹配时，`items` 为空，`choices` 可带未过滤的已发布摘要，供调整检索。

列表仅返回 ID、版本、状态、类型、标题与适用条件。列表和历史均默认每页最多 5 条，可用 `limit` 选 1 到 10 条。Direct 对超过上限的请求自动按上限分页。若返回 `nextOffset`，以其值作为下一页的 `offset`。并发变化时页面可能移动，最终以读取到的版本和状态为准。

标题、适用条件、正文、例外分别最多 96、240、2400、360 个 UTF-16 代码单元。证据引用为 1 至 8 条，每条最多 160，原因最多 240。提议还须保证完整读取结果连同默认 Direct JSON 包装不超过 3072 个 UTF-8 字节。超过限制会要求缩短，避免例外和证据被截断。列表和历史会按同样的字节上限提前分页。这个上限不代表模型实际消耗的 Token 数，实际成本还取决于工具定义、调用次数和模型返回的用量。
