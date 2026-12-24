<p align="center">
  <img src="src/ui/assets/agents/worker-sage.webp" width="60" alt="">
  <img src="src/ui/assets/agents/worker-blue.webp" width="76" alt="">
  <img src="src/ui/assets/agents/worker-clay.webp" width="60" alt="">
</p>

<h1 align="center">Roppo</h1>

<p align="center"><strong>一个本地工作区，既能和一位 AI 助理对话，也能带着一支团队协作。</strong></p>

<p align="center">
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/README.md">使用文档</a> ·
  <a href="https://github.com/pythc/agent-hub/releases">版本发布</a> ·
  <a href="CONTRIBUTING.zh-CN.md">参与贡献</a> ·
  <a href="README.md">English</a>
</p>

让一个助理追查 Bug，另一个编写能复现问题的测试。在同一个会话里查看两边的进度，核对代码差异和测试输出，再决定合入哪些改动。

![Roppo 左侧是助理列表，中间展示发布清单，右侧是项目工作台](docs/images/workspace.png)

## 快速开始

在 macOS 或 Linux 上准备好 **Node.js 22.19+**、npm、Git、curl 7.71+ 和 tar。首次安装需要联网。

```sh
git clone https://github.com/pythc/agent-hub.git roppo
cd roppo
npm ci
./start.sh
```

1. 打开终端输出的本机链接，创建账号。
2. 点击左栏齿轮，进入**设置 → 模型与推理**，添加并测试[模型连接](docs/guides/models.md)。可以使用 OpenRouter、OpenCode 或兼容 API。
3. 新建助理，直接发送消息。也可以打开一个项目，试试这个任务。

   > 选一个用户能用到的功能，找到对应的测试，告诉我怎么运行，再指出一个还没覆盖的场景。先别改文件。

下次在仓库目录运行 `./start.sh` 即可回到工作区。新建的个人实例默认把数据保存在 `~/.roppo`。模型请求会发往你选择的服务，可能产生费用。

<details>
<summary>Linux、Docker 和可选的 LaTeX 排版环境</summary>

Linux 上的沙箱命令需要 Bubblewrap、socat 和用户命名空间。宿主要求和 Docker Compose 用法见[部署指南](docs/operations/deploy.md)。

如果网络中断导致安装器跳过可选的排版资源，聊天仍可使用。恢复联网后运行 `npm run setup:latex`，即可续装并验证 [LaTeX 资源](docs/operations/deploy.md#latex-排版资源)。

</details>

## 和团队一起工作

**并行开发。** 在 Git 项目中，每个编程助理都有[独立的工作树](docs/guides/agents.md)，启动时会继承父级已暂存和未暂存的改动。你可以继续编辑，助理仍在原来的快照上测试。

**接续研究。** 在空白会话里点击 **+ → 加载团队模板**。从一个问题出发，可以让[构思与计划团队](examples/teams/research-ideation-planning-team.yaml)设计研究方案。已有实验结果时，可以交给[科研六人组](examples/teams/research-publication-team.yaml)复核、绘图和撰写论文。

**追踪证据。** 助理之间能直接互发消息。主助理先看摘要，需要核对细节时再打开完整报告。任务转到后台后，仍可在协作时间线查看进度。

## 继续探索

| 我想做什么 | 从这里开始 |
| --- | --- |
| 在终端里接着聊 | [CLI 安装与登录](docs/guides/cli.md) |
| 查看议题、消息或已登录的网页 | [GitHub、Linear、Slack 和 MCP](docs/guides/connectors.md) · [浏览器与桌面](docs/guides/browser.md) |
| 查找模型、数据集或比赛 | [Hugging Face](docs/guides/connectors.md#hugging-face) · [Kaggle](docs/guides/connectors.md#kaggle) |
| 在微信或 QQ 中与助理对话 | [连接消息渠道](docs/guides/connectors.md#wechat-and-qq) |
| 打电话给 Roppo 团队 | [接入 Twilio Voice](docs/operations/twilio-voice.md) |
| 管理助理记住的内容 | [记忆设置](docs/guides/memory.md) |
| 升级或迁移实例 | [备份与恢复](docs/operations/maintenance.md#backups-and-restore) · [远程工作区](docs/operations/devices.md) |

默认宿主供单人在本机使用。工作树隔离文件版本，命令可以访问哪些文件、进程和网络由执行环境决定。

## 面向开发者

[独立 Harness](packages/harness/README.md) 负责运行 Agent、按需发现工具、执行审批和委派任务。你可以把它嵌入自己的 TypeScript 应用，也可以沿着[一次请求的调用路径](docs/development/architecture.md)，查看 Roppo 如何为它提供凭据、权限策略和聊天界面。

## 社区

[获取帮助](SUPPORT.md) · [反馈问题](https://github.com/pythc/agent-hub/issues/new/choose) · [参与贡献](CONTRIBUTING.zh-CN.md) · [私下报告漏洞](SECURITY.md)

[Apache License 2.0](LICENSE) · [声明](NOTICE) · [第三方致谢](THIRD_PARTY.md)
