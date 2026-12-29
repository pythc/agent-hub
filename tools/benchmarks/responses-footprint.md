# Responses 请求形状观测

用于比较两次本地发送的结构和服务端用量回执。由评测宿主选择启用，运行时没有自动接入。不增加工具，不修改请求，不干预 Agent 决策。

## 接入

为每个按顺序发送的会话各创建一个实例。并发的多个 Agent、分支和重开会话分别使用独立实例。同一条流上的重试按实际派发顺序记录。完成本地准入和权限检查后，在发出前把解析后的请求传给 `observe`，将返回值保存在该次派发的本地回执旁。输入应当是 JSON 解析后的对象，`input` 必须是数组。传输失败也保留尝试记录。业务允许丢失诊断数据时单独处理诊断异常。

```js
import { createResponsesFootprint } from './responses-footprint.mjs'

const stream = createResponsesFootprint()
function onDispatch(parsedRequest, localReceipt) {
  localReceipt.shape = stream.observe(parsedRequest)
}
function onConversationEnd() {
  stream.reset()
}
```

## 解释

- `sharedItems` 和 `sharedBytes` 从第一个输入项开始比较连续相同的完整项，遇到第一处变化停止。字节数按各项重新 JSON 序列化后的 UTF-8 长度累加，不含外层数组、逗号、HTTP 编码或其它字段。之前附在结尾的临时观察被替换时，也会缩短这个前缀。
- `previousItems`、`previousBytes` 和跨请求变化标记在第一步为 `null`。`cacheKeyPresent` 只描述字段是否有值。`cacheKeyChanged`、`instructionsChanged`、`toolsChanged` 和 `modelChanged` 分开比较。请求对象的键顺序也可能影响序列化结果。
- `recallOffered` 检查直接工具和订阅工具命名空间。`hasWindowMarker` 只识别当前 Roppo 客户端的开发者历史引用标记。`markerChanged` 也包含引用首次出现、替换和移除。标记只能用来发现待核查的上下文变化。需要结合当时的工具、角色、授权及历史策略核实。
- 返回值只有非负整数、布尔值和 `null`。上一份内容的摘要在实例内部临时保留，不输出摘要、消息、图像、工具参数、缓存键或账号。观测器不保存请求对象。调用方仍需保护外层回执和会话映射。
- 前缀长度不直接对应 Token、计费或服务端缓存命中。应单独按真实用量回执汇总输入、缓存输入、输出和缺失计量。一次重试或提前中断可能没有对应回执。

运行 `node --test tools/benchmarks/responses-footprint.test.mjs` 可验证边界。
