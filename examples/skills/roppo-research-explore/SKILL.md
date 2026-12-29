---
name: roppo-research-explore
description: 续接已有实验、检验研究假设或比较多个候选时，利用正反证据判断是否继续、转向或收尾。单纯润色和常规问答通常无需使用。
---

从用户的目标和获准使用的材料出发。选交付版本时考虑用户指定的成本、指标与取舍。检验机制时区分能解释现象的证据与单次性能变化。

## 续接研究

优先查可能改变判断的材料。问题的上下级、候选版本的来源和实验的重试关系可以不同。已完成的负结果、无效评估和连接中断含义不同。断线后远端作业可能仍在运行，重提之前确认原作业状态或说明无法确认。

若有授权的研究连接，可用 research_read 查看问题、笔记和关联记录。摘要用于定位，具体数值与条件可回查原始记录。笔记的 corrected_evidence 指向已更正的测量，superseded_by 指向后续修订。追溯相关反例，判断旧结论是否仍成立。没有连接时直接使用已有文件和日志。

## 记录和选择

需要留存且有写入授权时，可用 research_idea 登记问题，或用 research_note 引用具体证据、解释与适用范围。修订旧笔记可用 supersedes_id，有分歧也可独立记录。记录失败无需重跑实验。只有读取授权时直接在回复中说明发现。

复现、补对照、组合、更换方向和直接结束都可以。组合方案的效果需有自身证据。按用户目标和已有证据自行决定工具、分工和停止时机。只要求分析时直接交付判断与局限。

### 可选的候选交接与配对比较

项目材料使用 inputs 和相对路径。环境另行提供的挂载按其说明访问，不填入项目路径。派工时可用 wait 指定等待秒数，例如 wait: 30，收到部分进度仍需区分未完成的任务。

需要单个成果时，可用 job_control 的 workspace 读取已提交的成员文件及 revision。在有项目合并权限时，可用 integrate 指定 id、path、sourceRevision、targetRevision 和 testCommand，另存时指定 to。新路径用 new，替换已有文件用其当前 revision。只导入选中文件，其余变更留在成员工作区。整批合并时省略这些文件参数。

若已获授权，可用 research_candidate 的 source_ids 记录来源，在 research_run 用 candidate_id 和 protocol_id 绑定版本与协议。execution 可留命令、环境、参数或逐例文件引用，cases 可按稳定 id 留测量、耗时和失败。无需为登记而重做实验。

例如总分相近时，若当前连接支持，可用 research_compare 的 paired=true 对齐样本，查看各自胜负、未配对数据、失败和耗时。可据此再看原始差异或直接选版。逐例使用已知答案择优不能当作组合方案的实测结果。

成员的 reportedArtifact 是自报信息。可核对版本、条件与来源后，用 research_note 的 handoff 关联 candidate_id、run_id 和可选基线运行 reference_id、反例运行 counterexample_ids、报告位置 report_ref。可用 research_read 的 view=handoffs 按候选或问题 id 取对照摘要。注意更正、覆盖缺口和未核实的来源。无需为交接专门建库。
