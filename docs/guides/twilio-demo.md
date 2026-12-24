# Roppo × Twilio Voice 演示脚本

目标成片 **2 分 35 秒**，保留剪辑余量，最终 YouTube 时长严格小于 3 分钟。英文台词可直接读，时间是分镜安排。开头用真实通话原声，不放标题动画。

## 录制准备

- 按[部署指南](../operations/twilio-voice.md)接好真实号码。录制时只允许自己的手机呼入，使用干净的演示状态目录，取得参与者录制和发布同意。用另一台设备拍手机免提和通话计时，确认两端声音都能听清。
- 先完整试拨。给 planner 和 reviewer 的共同任务是应对户外发布会下雨。保留本次通话的实际转写、任务分配和 Router 回复。只展示核对过的字段，遮住私人号码、密钥、签名、账户标识和登录链接。关闭通知。
- 在另一个普通 Roppo 工作区准备空白会话、[团队模板](../../examples/teams/research-ideation-planning-team.yaml)和一项真实长任务的进度与报告。口播时说明画面切换，避免让评委误以为公开电话能访问私人会话。
- 留存本次更新前的版本、PR、带日期的提交、部署版本和真实通话记录。提交前对照 Devpost 官方规则核实参赛窗口、截止时区、评审结束日和链接权限。只把窗口内实际新增的语音能力列为本次更新。

## 开场 0:00–0:15

| 时间 | 画面和声音 |
| --- | --- |
| 0:00–0:05 | 第一帧就是已接通的手机和正在走的通话计时。保留真实问候 “Roppo AI. We transcribe your call. What can our team help with?” |
| 0:05–0:11 | 来电者对着免提说 “Our outdoor launch might get rain. Ask the planner and reviewer what to do.” |
| 0:11–0:15 | 保留电话里的 “One moment.” 和现场声音，画面并列本次真实转写。若已听到团队回复，让它自然接下去。 |

不要预写 AI 的答案。若等待较长，先保留开头连续的真实通话，之后仅剪掉等待，在切点标注 “Wait shortened”。收听同一次电话的实际回复，再录一句追问 “What should I do first?”。若转写、派工或结果不符合要展示的情节，调整问法重新完整录制。

## 后续镜头与英文口播

**0:15–0:40 · 听到团队结果**

先让电话原声独占音轨，字幕照实抄录。切到同一通电话的转写和对应回复，突出相同的关键词。

> I’m away from my desk, and the weather could change our launch plans. I just called my Roppo team. Here’s what happened while I was on the line.

**0:40–1:05 · 这次新增了什么**

展示本次 PR 和简短流程图。沿着实际请求依次点亮 Phone → Twilio Gather → Roppo Router → Team → Twilio Say。展示回调时隐藏表单原文和完整 URL。

> Roppo already coordinated agents. For this hackathon, we added a phone channel. Twilio answers the call and transcribes my question. Roppo checks the signed webhook and routes the transcript as a team message. While the team works, Twilio keeps the line open and reads the reply back to me.

**1:05–1:30 · Multi-agent native**

用这通电话的实际任务记录，对照 planner 的建议、reviewer 的风险提示和 Router 汇总。只有确实派给两位成员时才使用下面的双角色台词。

> Roppo is multi-agent native. The planner suggests a next step. The reviewer looks for what could go wrong. The coordinating agent brings their reports together, so I can hear the takeaway on the phone and ask a follow-up.

**1:30–1:55 · 长程任务稳定性**

切换画面并标注 “Roppo workspace · separate example”。打开一项较长任务，展示任务状态、交接记录和实际报告。用真实记录解释如何接续工作，不承诺通话可以无限等待。

> Here’s a longer task in my private workspace. I can see who owns it, what’s still running, and what the team has already checked. When I come back, I can pick up from those records. The phone session has its own time limit.

**1:55–2:20 · 团队模板和 personal agent**

普通会话中点击「+」加载研究构思与计划团队，展示角色，再切回个人助理。强调模板属于工作区，电话示例使用独立配置的团队。

> I can start with a personal agent for everyday questions. For research, I can load a team template with roles already defined. The public phone demo has its own team and an isolated conversation for each call. My private chats stay separate.

**2:20–2:35 · 让评委试拨**

回到手机原声，放真实号码的国际拨号格式、英文试拨问题和项目链接。只展示预留给评审的公开号码。

> Try calling the number on screen. Give the team a plan, ask what might go wrong, and follow up with a change. That’s Roppo, one phone call away.

## 提交前

用未登录的浏览器打开 YouTube 链接，确认评委无需申请权限，原声、字幕和号码清楚。用未加入白名单的另一部手机从头试拨，确认能听到真实回复。把可拨号码、视频链接、试拨问题和本次改动证据填入 Devpost，保留提交回执。
