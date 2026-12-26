# 项目共享任务

已获项目授权的常驻 Roppo 可以通过 `project_team` 同时维护一项工作。任务归属一个项目，记录更新者的会话 ID、修订号和时间。普通私人待办继续由各自会话管理，不自动复制到项目中。

邀请会话、配置角色和工具权限见[项目团队设置](project-knowledge.md)。

## 创建与并行复核

负责人创建一项工作，需要时登记外部记录的引用。`links` 只保存字符串，平台不会读取目标、验证结论或扩大访问权限。仅写入适合所有项目成员阅读的内容。

```json
{"action":"task_create","title":"比较两版延迟","status":"复核中","links":["question:Q1","protocol:P1"],"requestId":"comparison-01"}
```

以下示例中的 UUID 替换为实际返回的 `id`。需要并行复跑和审查时，成员可用同一 `parent` 创建多个子任务。`assignee` 是协作标记，不是权限或互斥锁。`status` 可自行定义。

```json
{"action":"task_create","title":"独立复跑","parent":"b8d18a8c-16f3-4b6a-b40c-e0b369269054","assignee":"复核员甲"}
```

`task_list` 和 `task_history` 以追加顺序分页，默认 5 项，最多 20 项。Direct 会自动限制过大的请求，列表和历史还会根据 3072 字节的回执预算提前分页。将返回的 `nextOffset` 作为下一页的 `offset`。列表不展开正文或链接，历史仅给出版本、作者、变动字段或冲突标识。`task_read` 携带 `id` 可取完整当前内容，再指定 `revision` 可取对应历史版本。

## 并发修改

更新必须带读取时的 `revision`。只填写要变动的字段。`links` 是整组替换，可用空数组清空。`body`、`status`、`assignee`、`parent` 可用 null 清空。

```json
{"action":"task_update","id":"b8d18a8c-16f3-4b6a-b40c-e0b369269054","revision":1,"links":["question:Q1","protocol:P1","candidate:C2","acceptance:R7"]}
```

- 初始版本为 1。实际变更后加 1，完全相同的当前值不增加版本。创建、更新或分支可带 `requestId`。同一成员在同一项目重试相同请求时得到原回执，换参数需换 ID。
- 传入旧版本时，当前任务保持原样，提案单独保存。回执中的 `conflict` 是提案 ID，`revision` 是当前版本，`fields` 是双方都动过的字段，`changed` 提供当前值、修改者和版本。较长正文和超过 3 个链接的值会标记 `truncated`。即使 `fields` 为空，也要由成员判断是否重新提交。
- 用 `task_read` 传入原任务 `id` 和 `conflict` 可查阅提案。`proposed` 根据当时读取的版本还原，不含此后其他成员的修改。相同成员在同一基础版本重复提交相同冲突只保留一份提案。
- 成员可以讨论、基于新版本重新提交，或用 `task_fork` 传入原任务 `id` 和 `conflict` 将提案单独立项。也可指定历史 `revision` 分支，或省略两者复制当前版本。分支从 1 开始并记录 `from`，不会覆盖原任务或自动改变采纳状态。

跨项目引用和任务父子环会被拒绝。私聊历史清理不会连带删除项目共享记录。

## 嵌入独立 Harness

使用 `sharedTaskInput.parse` 校验操作，`sharedTaskPatch` 提取可编辑字段。由宿主绑定项目、调用者和时间。`createSharedTask` 返回初始快照，`updateSharedTask` 接受当前快照、预期版本、变动字段和更新者信息。宿主必须在同一原子事务中读取最新快照，保存更新后的历史和当前版本，或保留冲突提案。授权、存储、领域规则和提案处理决定由宿主负责。
