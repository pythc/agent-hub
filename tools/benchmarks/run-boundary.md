# 限额评测中的工具收尾

`createRunBoundary` 是供单个 Node.js 评测进程选用的本地控制器。它不改变 Roppo 默认行为。一个预算下的所有参与者共用同一实例。宿主负责授权、预留、计量、命令时限、停止进程和封存文件。只要有参与者绕过这个实例或运行在另一个进程，该实例就无法保证全组停止。

```js
import { createRunBoundary } from './run-boundary.mjs'

const gate = createRunBoundary({ wallMs: remainingMs, graceMs: 180_000, signal })
const finished = gate.done.then(record => freezeAndCleanUp(record))

async function nextRequest(request) {
  const ticket = await reserve(request)
  if (!ticket) {
    gate.stop()
    return
  }
  try {
    return await gate.request(() => sendAndAccount(request, ticket))
  } finally {
    release(ticket)
  }
}

function startApprovedTool(action) {
  return gate.tool(() => runUntilExited(action))
}
```

这里的 `reserve` 仅在确定终止整轮时返回空值。临时等待其他回执、单个角色被拒绝时，由原调度器处理。传入的是启动函数，鉴权和异步排队应先完成，在最后一个同步派发点检查入口，不能先启动再传入 Promise。

* `request` 在关闭后同步抛错。已发请求照常接收用量，宿主单独结算。`tool` 在关闭后返回拒绝的 Promise，原有工具的值和错误直接交给调用方。工具的 Promise 应在真实退出和文件写入完成后才结束。
* 无需等待的操作也经过 `request` 检查。不要把等待新的模型决策或其他未来调用的操作计入收尾。不要在计入收尾的工具内部等待 `gate.done`。跨进程的后续动作应在各自真正启动前重新检查授权和入口。
* 额度耗尽或正常结束时调用 `stop()`。它立即关闭两个入口并返回唯一的 `done`。未指定 `graceMs` 则不等待。有等待额度时，只等已经登记的工具。等待不重置总墙钟，也不延长各条命令原有的限制。`wallMs` 为创建时剩余的正整数毫秒，`graceMs` 为非负整数，均小于 2³¹。
* 宿主只从一个地方消费 `done` 并封存，异步回调只记录状态。完成原因包括全部结束 `settled`、等待用尽 `grace`、总时限 `deadline` 和外部取消 `cancelled`。`pendingAtStop` 是停止时正在执行的数量，`unfinished` 是封存通知时未按时结束的数量，`waitMs` 是实测等待毫秒。取消和到达总时限均不再等待。
* 控制器不自行终止进程或制作文件快照。异步定时器会受事件循环阻塞影响。要严格约束物理写入，应在执行环境另设命令截止和外部看门狗，先固定可提交字节，再处理超时退出和后续用量回执。宿主应保存封存失败和残留进程证据。不要把收尾时间当成免费的算法时间。

在仓库根目录运行 `node --test tools/benchmarks/run-boundary.test.mjs`。测试无需模型或容器。
