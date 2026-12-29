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

## Open Agentic Web 演示站

[静态站点](site/) 将 Roppo 原生多智能体协作流程适配到 [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/)。选择团队模板，点击 **Run team**，个人助手会读取模板，委派调研、规划和复核，最后汇总成可下载的报告。默认模拟模式使用预写回复，修改题目后会得到通用提纲。在 **Model settings** 里可选 OpenAI、OpenRouter，或填写可信的 OpenAI 兼容 HTTPS 基础地址（例如 `https://provider.example/v1`）。提供商需允许浏览器跨域请求。填入个人密钥和支持流式响应与工具调用的模型。提供商会收到任务及团队消息，可能产生费用。刷新页面会清除密钥。

每次运行只在当前标签页内有效。处理长程任务时，[本地工作区](docs/guides/agents.md) 会保留任务记录，在恢复前核对中断时的执行状态。

| [MVP 规范](https://github.com/cognizant-ai-labs/agentic-web/blob/e4a8727d5c6807233b8976f28494bbdac7bc1c6e/docs/worldwide_agentic_web_mvp_spec.md) | 站点实现 |
| --- | --- |
| 发现与可移植性（§2、§3.3） | [agent-manifest.json](site/agent-manifest.json) 指向 [agent-network.json](site/agent-network.json)，后者用可直接加载的 Neuro SAN 图描述指令、能力和输入格式。 |
| 浏览器执行（§3、§4） | 构建时复制固定版本的参考运行时。两种模式均由浏览器执行网络，通过[只读站点操作](site/templates.js)获取所选模板。 |
| 跨站调用（§3.2、§5） | 调用方通过清单解析网络标识 `<站点根路径>/roppo`，在自己的浏览器运行 `personal_agent`。站点不提供 POST 服务。[links.json](site/links.json) 未绑定外部网络，默认禁止主动跨站委派，模板读取仅限本站。[NANDA Index](https://github.com/projnanda/nanda-index-v2) 注册可选，需单独办理。 |

**部署到 GitHub Pages**

1. PR 合并后，打开 **Settings → Pages → Source**，选择 **GitHub Actions**。发布会替换本仓库已有的 Pages 站点。
2. 在 **Actions → Publish Roppo agentic site** 选择 `main`，点击 **Run workflow**。[手动工作流](.github/workflows/agentic-web.yml) 只上传构建出的静态目录。更新后需重新运行。
3. 用未登录的浏览器打开部署结果中的 URL。本仓库默认地址为 `https://pythc.github.io/agent-hub/`。运行示例，确认清单、网络和链接文件均通过 HTTPS 返回 JSON，且允许跨域读取。提交能直接读取清单的站点首页 URL。主办方会对这个地址运行 [Stage 1 验收脚本](https://github.com/cognizant-ai-labs/agentic-web/tree/main/conformance)。本地模拟通过仍需在上线后确认公网访问和真实模型可用性。

在仓库根目录执行以下命令即可本地预览。首次构建需要访问 GitHub。构建后可在装有 Playwright 和 Chromium 的 Python 环境中运行 `python3 tests/acceptance/agentic-web.py` 执行[浏览器测试](tests/acceptance/agentic-web.py)。

```sh
bash tools/build-agentic-web.sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory .local/agentic-web
```

## 继续探索

| 我想做什么 | 从这里开始 |
| --- | --- |
| 在对话旁编辑文件、运行命令 | [文件管理器、交互式终端与快捷键](docs/guides/chat.md) |
| 审阅任务、比较改动或在副本试用旧版本 | [审阅任务和对比运行](docs/guides/workbench.md) |
| 操作另一台电脑上的 Roppo | [配对设备和共享指定会话](docs/guides/roppo-peers.md) |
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
