# 团队经验的跨会话评测

这个目录包含合成的星台项目、盲测题、独立评分器和 Direct 运行器。通用 Harness 与项目工具均不读取这些题目和答案。每个阶段重开同一份隔离状态，每道题使用一个没有对话历史的会话。可检查跨会话保存、方法修订和撤回后的可见性。无法推断数月后的保留率，也无法验证原会话能否忘记已读到的旧结论。

## 两种实验

- `runArm` 用宿主提供的作者和审阅身份，经正式项目服务写入固定资料。`off` 没有团队授权，`empty` 有授权但无预置资料，`reviewed` 有经过审阅的资料。各组的模型、强度、题目和单题上限相同，每题最多 8 步和 12 次工具调用。只有求解者调用模型。模型可自行选择是否查阅、如何作答。保留完整的授权工具，记录写操作以便发现污染。
- `runCollaboration` 另开一个项目。一个真实模型会话撰写经验并创建任务，第二个会话拿到独立的对照点，自行决定发布与否并登记任务，第三个新会话答题。每个角色结束后用独立普通成员查看已发布版本和任务状态。这里应计入三个角色的用量，单独报告，不与第一种固定材料实验合并。

`initial` 包含一条有效经验、一条有效技能和一条未审干扰材料。`revised` 批准更新后的经验。`revoked` 撤回该经验，技能继续有效。5 道题需要相应资料，另 3 道检查已校准值、全样本等权平均和撤回后证据不足。评测以末行单个数值或 `UNKNOWN` 严格计分，同时列出读到目标正文、命中旧答案、无效输出、配对退步与缺失数据。未命中查询和选择目录不计为读过正文。仅凭与旧答案相同的数值无法确认模型采用了旧资料。

## 运行

从仓库根目录执行离线自测。无需账户或模型。

```sh
node --test examples/research-team-eval/protocol.test.mjs
```

在已经授权的本地 Responses 后端测试环境，用 `node --import tsx` 调用下列函数。每个实验臂各开一个进程，`dir` 使用尚不存在的独立绝对目录。`backend` 为宿主已经配置的 `openai-responses` 后端定义，`model`、`effort` 和 `repeat` 在三组中保持相同。订阅账号需要测试宿主为隔离的 Runtime 提供已授权凭据。不要复制个人状态库或把密钥写入结果。

```js
import { writeFileSync } from 'node:fs'
import { runArm, runCollaboration } from './examples/research-team-eval/run.mjs'

export async function trial({ dir, backend, model, arm, repeat, effort = 'low' }) {
  const run = arm === 'collaboration' ? runCollaboration : runArm
  return run({ dir, backend, model, arm, repeat, effort,
    save(rows) {
      writeFileSync(dir + '.json', JSON.stringify(rows, null, 2), { mode: 0o600 })
    }
  })
}
```

将 `off`、`empty`、`reviewed` 的结果文件交给评分器。可一次提供多次重复，每一对题号和重复编号下各组至多出现一次。单独保留中断、重试和调试记录。

```sh
node examples/research-team-eval/score.mjs off.json empty.json reviewed.json > summary.json
```

运行器临时记录本进程 `fetch` 的 Responses 请求状态、请求和返回的模型名、强度、工具字节数、动作、耗时及后端 usage 回执。不要在有其他流量的服务进程内启动。工具字节数只用于诊断。`observedTokens` 汇总输入和输出，已含缓存命中，`uncached` 等于总量减去已报告缓存。`pairs` 中成本比较要求双方都有合规答案、所有尝试都成功且用量逐次齐全。有请求没有响应时，实际总消耗未知，不能把该次消耗当作零。
