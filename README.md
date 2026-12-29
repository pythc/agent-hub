<p align="center">
  <img src="src/ui/assets/agents/worker-sage.webp" width="60" alt="">
  <img src="src/ui/assets/agents/worker-blue.webp" width="76" alt="">
  <img src="src/ui/assets/agents/worker-clay.webp" width="60" alt="">
</p>

<h1 align="center">Roppo</h1>

<p align="center"><strong>A local workspace for one AI assistant or a whole team.</strong></p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="docs/README.md">Documentation</a> ·
  <a href="https://github.com/pythc/agent-hub/releases">Releases</a> ·
  <a href="CONTRIBUTING.md">Contributing</a> ·
  <a href="README.zh-CN.md">简体中文</a>
</p>

Ask one agent to trace a bug while another writes a failing test. Follow both in the same conversation, inspect the diff and test output, and choose what to merge.

![Roppo showing a release checklist beside the project workbench, with assistants in the sidebar](docs/images/workspace.png)

## Quick start

On macOS or Linux, install **Node.js 22.19+**, npm, Git, curl 7.71+, and tar. Run the following commands with internet access.

```sh
git clone https://github.com/pythc/agent-hub.git roppo
cd roppo
npm ci
./start.sh
```

1. Open the local URL printed by the launcher and create your account.
2. In **Settings → Models & reasoning**, add a [model connection](docs/guides/models.md) and test it. You can use OpenRouter, OpenCode, or a compatible API.
3. Create an assistant and send a message. Or open a project and try this prompt.

   > Find the tests for one user-facing feature. Show me the command to run them and a case they miss. Leave the files unchanged.

Run `./start.sh` again to reopen your workspace. A new personal installation stores its data in `~/.roppo`. Model requests go to the provider you select and may incur charges.

<details>
<summary>Linux, Docker, and optional LaTeX setup</summary>

Linux sandboxed commands require Bubblewrap, socat, and user namespaces. See the [deployment guide](docs/operations/deploy.md) for host requirements and Docker Compose.

If a network interruption skips the optional typesetting download, you can still chat. Run `npm run setup:latex` to resume and verify the [LaTeX resources](docs/operations/deploy.md#latex-排版资源).

</details>

## Work with a team

**Build in parallel.** In a Git project, each coding agent gets a separate [worktree](docs/guides/agents.md). It inherits the parent’s staged and unstaged changes when it starts. You can keep editing without changing the files the agent is testing.

**Hand off research.** In an empty chat, use **+** to load a [team template](docs/guides/teams.md). Start with the [research planning team](examples/teams/research-ideation-planning-team.yaml) to turn a question into a study plan, or give the [publication team](examples/teams/research-publication-team.yaml) existing results to review, plot, and write up.

**Follow the evidence.** Teammates can message one another directly. The coordinating agent gets summaries and can open a full report when it needs the details. Follow progress in the collaboration timeline while background work continues.

## Open Agentic Web demo

The [static site](site/) adapts Roppo’s multi-agent native workflow for the [Open Agentic Web Challenge](https://cognizant-agenticweb.devpost.com/). Choose a team template and select **Run team**. Your personal agent reads the template, delegates research, planning and review, then returns a downloadable report. The default simulation uses scripted replies. Edited briefs get a generic outline. **Model settings** enables live calls with your own key for OpenAI, OpenRouter or a trusted OpenAI-compatible HTTPS endpoint. Enter a base URL such as `https://provider.example/v1`. The provider must allow browser requests. Use a model with streaming and tool calling. The provider receives the task and team messages and may charge you. Reloading clears the key.

Each run lives in one browser tab. For long-running tasks, the [local workspace](docs/guides/agents.md) retains task records and checks interrupted work before resuming it.

| [MVP profile](https://github.com/cognizant-ai-labs/agentic-web/blob/e4a8727d5c6807233b8976f28494bbdac7bc1c6e/docs/worldwide_agentic_web_mvp_spec.md) | Published interface |
| --- | --- |
| Discovery and portability (§2, §3.3) | [agent-manifest.json](site/agent-manifest.json) points to [agent-network.json](site/agent-network.json), a resolved Neuro SAN graph with instructions, capabilities and input schemas. |
| Browser execution (§3, §4) | The build copies the pinned reference runtime. Both modes run the graph in JavaScript. The read-only [site action](site/templates.js) provides the selected template. |
| Peer access (§3.2, §5) | A caller resolves `<site-base>/roppo` through the manifest and runs `personal_agent` locally. This is a network reference, not a POST endpoint. [links.json](site/links.json) is empty. Outbound peers are disabled and the page action stays local. [NANDA Index](https://github.com/projnanda/nanda-index-v2) registration is optional and separate. |

**Deploy with GitHub Pages**

1. Once the PR is merged, choose **Settings → Pages → Source → GitHub Actions**. Publishing replaces this repository’s Pages site.
2. Under **Actions → Publish Roppo agentic site**, select **Run workflow** on `main`. The [manual workflow](.github/workflows/agentic-web.yml) uploads only the assembled static directory. Rerun it after updates.
3. Open the URL from the deployment in a signed-out browser. For this repository the default is `https://pythc.github.io/agent-hub/`. Run the example and check that the manifest, network and links return JSON over HTTPS with cross-origin access. Submit the exact page URL that serves the manifest. The organizers use the [Stage 1 checker](https://github.com/cognizant-ai-labs/agentic-web/tree/main/conformance) against that URL. A local scripted pass does not verify public hosting or real model access.

To preview locally, run these commands from the repository root. The first build needs GitHub access. To run the [browser test](tests/acceptance/agentic-web.py), use Python with Playwright and Chromium and run `python3 tests/acceptance/agentic-web.py` after building.

```sh
bash tools/build-agentic-web.sh
python3 -m http.server 4173 --bind 127.0.0.1 --directory .local/agentic-web
```

## Explore Roppo

| I want to… | Start here |
| --- | --- |
| Edit files and run commands beside a chat | [File manager, terminal and keyboard shortcuts (Chinese)](docs/guides/chat.md) |
| Review a run, compare changes or try a saved version in a copy | [Review work and compare runs](docs/guides/workbench.md) |
| Use Roppo on another computer | [Pair devices and share selected chats](docs/guides/roppo-peers.md) |
| Continue a chat in my terminal | [CLI setup and login](docs/guides/cli.md) |
| Work with issues, messages, or signed-in sites | [GitHub, Linear, Slack, and MCP](docs/guides/connectors.md) · [Browser and desktop](docs/guides/browser.md) |
| Find models, datasets, or competitions | [Hugging Face](docs/guides/connectors.md#hugging-face) · [Kaggle](docs/guides/connectors.md#kaggle) |
| Chat with an assistant in WeChat or QQ | [Messaging setup](docs/guides/connectors.md#wechat-and-qq) |
| Call a Roppo team by phone | [Twilio Voice setup](docs/operations/twilio-voice.md) |
| Control what an assistant remembers | [Memory settings](docs/guides/memory.md) |
| Upgrade or move an installation | [Backups and recovery](docs/operations/maintenance.md#backups-and-restore) · [Remote workspaces](docs/operations/devices.md) |

The default host serves one local user. Worktrees separate file versions. Your execution environment controls which files, processes, and networks commands can access.

## For developers

The [standalone Harness](packages/harness/README.md) runs the agent loop, discovers tools on demand, and handles approvals and delegation. Embed it in a TypeScript application or follow a request through the [Roppo host](docs/development/architecture.md) to see how it supplies credentials, policies, and the chat UI.

## Community

[Get help](SUPPORT.md) · [Report a bug](https://github.com/pythc/agent-hub/issues/new/choose) · [Contribute](CONTRIBUTING.md) · [Report a vulnerability privately](SECURITY.md)

[Apache License 2.0](LICENSE) · [Notices](NOTICE) · [Third-party credits](THIRD_PARTY.md)
