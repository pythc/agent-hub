# Third-party notices

Original Roppo code is distributed under Apache-2.0; this does not relicense
the following components. Package versions and integrity hashes are pinned in
`package-lock.json`. Preserve their notices when redistributing.

## Twilio Voice

The [Twilio Node.js helper library](https://github.com/twilio/twilio-node) validates signed form submissions and generates TwiML. Its MIT license is included in the installed package.

## Open Agentic Web demo

The static site build copies the [Cognizant AI Lab browser runtime](https://github.com/cognizant-ai-labs/agentic-web/tree/287d599e180256b79786e30e5a435ef6de88050e/skills/agentify-website/runtime)
unchanged, including its Apache-2.0 license and nsDeploy provenance in
`runtime/LICENSE.txt` and `runtime/README.md`. The demo supplies its own interface,
read-only page action and scripted inference adapter.

## Gemini CLI

The optional loop detector adapts [LoopDetectionService](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/core/src/services/loopDetectionService.ts)
and [loop recovery](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/core/src/core/client.ts#L1431)
from Gemini CLI, Copyright 2025 Google LLC, licensed under [Apache-2.0](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/LICENSE).
Roppo replays text boundaries at the reply boundary, pairs skipped tool calls with receipts,
and uses its own Gemini transport for the optional model check.

The optional history projection adapts [chatCompressionService.ts](https://github.com/google-gemini/gemini-cli/blob/84cf74b131c2fce9c57d6f7aa7fff2602149b146/packages/core/src/context/chatCompressionService.ts).
It maps Roppo receipts to tool turns and preserves originals for recall.

## OpenAI Codex

The optional [Responses cache identity](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/codex-rs/core/src/client.rs)
and [lazy discovery cache](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/codex-rs/core/src/tools/handlers/tool_search.rs)
follow OpenAI Codex, Copyright 2025 OpenAI, [Apache-2.0](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/LICENSE).
Roppo keeps its own ranking and tool execution protocol.

Direct's optional completion callbacks follow the [Codex Stop and SubagentStop handler](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/codex-rs/hooks/src/events/stop.rs)
and [turn continuation](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/codex-rs/core/src/session/turn.rs).
The consecutive continuation cap follows the [Claude Code Stop documentation](https://code.claude.com/docs/en/hooks#stop-input). Roppo accepts structured host callbacks only.

## Pi Durable

Direct adapts the [execute checkpoint and replay rule](https://github.com/earendil-works/pi/blob/3f5ab4750def27ff2a2f0a28451a4ade8b925bbf/packages/durable/src/harness/tool.ts#L274),
[restart limit](https://github.com/earendil-works/pi/blob/3f5ab4750def27ff2a2f0a28451a4ade8b925bbf/packages/durable/src/harness/agent.ts#L61)
and [tool search declaration](https://github.com/earendil-works/pi/blob/3f5ab4750def27ff2a2f0a28451a4ade8b925bbf/packages/durable/src/tool-search/tool-search.ts#L35)
to its existing API thread receipts. See the [MIT notice](docs/licenses/pi-LICENSE).

## OpenCode

Direct adapts the [subagent checkpoint](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/session/compaction-subagents.ts)
and [native history projection](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/session/runner/to-llm-message.ts#L401)
to Roppo assistant identities and work records. See the [MIT notice](docs/licenses/opencode-LICENSE).

The opt-in background text compactor ports OpenCode's
[precomputation, default thresholds, template and reminder](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/session/compaction.ts),
[recent text](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/session/recent-text.ts),
[output limit](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/session/model-request.ts)
and [token estimate](https://github.com/anomalyco/opencode/blob/488a781b434df630e8eaf6674c037289d8849bc8/packages/core/src/util/token.ts).
Session ownership, cancellation and validation follow
[Codex async compaction](https://github.com/openai/codex/blob/24031ede1f0fd4ba164d9e653d4dc13cace3068e/codex-rs/core/src/session/async_compaction.rs).
Roppo validates a digest of its retained wire prefix and uses its existing archive and recall path on a miss.
Pending text is local to the registry. This adapter does not implement the Codex remote compaction protocol.

## Deep Agents

The optional text offload threshold and preview adapt [filesystem.py](https://github.com/langchain-ai/deepagents/blob/bd22f401582ee016cf9fa9354db3092551fd0dae/libs/deepagents/deepagents/middleware/filesystem.py),
[_message_eviction.py](https://github.com/langchain-ai/deepagents/blob/bd22f401582ee016cf9fa9354db3092551fd0dae/libs/deepagents/deepagents/middleware/_message_eviction.py)
and [backends/utils.py](https://github.com/langchain-ai/deepagents/blob/bd22f401582ee016cf9fa9354db3092551fd0dae/libs/deepagents/deepagents/backends/utils.py).
Roppo uses its existing scoped receipt store and pagination. See the [MIT notice](docs/licenses/deepagents-LICENSE).

## Hugging Face

The [Hugging Face logo](https://huggingface.co/front/assets/huggingface_logo-noborder.svg)
identifies the Hugging Face connector. See [Hugging Face Brand Assets](https://huggingface.co/brand).

## DeepSeek domain core

[Roppo’s domain core](src/vendor/dsh-core) comes from
[deepseek-ai/dsh-superagent-prototype](https://github.com/deepseek-ai/dsh-superagent-prototype/tree/8c32a9dc5d72c033816c6a8110b37f40cf94fba4)
under the [MIT license](src/vendor/LICENSE). Roppo changes the host restart
message in [reasons.ts](src/vendor/dsh-core/reasons.ts). The upstream
[engine tests](tests/upstream/core-engine.spec.ts) use a local import path.

## WeKnora adaptations

Selected search, text-splitting and memory primitives were adapted from
[Tencent/WeKnora](https://github.com/Tencent/WeKnora), commit
`e3fb2335bf3f8cadd32142380c60b2677a27bf99`. The original MIT notice is in
[`src/vendor/weknora/LICENSE`](src/vendor/weknora/LICENSE); the source paths and
hashes are recorded in [`upstream.json`](src/vendor/weknora/upstream.json).
The retained Go files are reference snapshots and are not a bundled service.

## Dependencies and UI components

The WeCom adapter imports @wecom/aibot-node-sdk 1.0.7 from the WecomTeam
package, which declares MIT licensing. Its source is not vendored here; exact
versions and integrity hashes are retained in package-lock.json.

- The former Execution page adapted affectUI’s [Button](https://www.affectui.com/components/button)
  and [Segmented Control](https://www.affectui.com/components/segmented-control)
  under the [MIT license](src/vendor/affectui/LICENSE). See the [component sources](src/vendor/affectui/provenance.json)
  and [Tool Access Map animation reference](src/vendor/tool-access-map/provenance.json).
- Chat uses React, Lucide, and Vite. Versions, attribution, and
  bundled notices are recorded in [docs/THIRD_PARTY_CHAT.md](docs/THIRD_PARTY_CHAT.md).
- Workspace terminals use xterm.js headless and its serialization addon for terminal state and replay, and node-pty for the native PTY. Both projects distribute their MIT notices with the installed packages. [xterm.js](https://github.com/xtermjs/xterm.js) · [node-pty](https://github.com/microsoft/node-pty)
- Browser execution uses agent-browser (Apache-2.0) and ws (MIT). See
  [docs/THIRD_PARTY_BROWSER.md](docs/THIRD_PARTY_BROWSER.md).
- Ordinary-mode sandboxing uses [Anthropic Sandbox Runtime](https://github.com/anthropics/sandbox-runtime)
  and the [VS Code ripgrep package](https://github.com/microsoft/vscode-ripgrep).
  Both retain the notices included in their installed npm packages.
- The MCP SDK and other installed dependencies retain the licenses shipped
  in their npm packages. This list is not a replacement for those notices.

The product screenshots in `docs/images/` were captured from Roppo using an
isolated local fixture. They are not screenshots copied from another product.

## Product demonstration

The [archived concept film](https://github.com/pythc/agent-hub/blob/399762573e388f42f9a2b9dbb4d0e9df8e597fa8/demos/roppo-concept-video/README.md) used Remotion 4.0.541. Its [license](docs/licenses/remotion-LICENSE.md) is preserved separately.

## Tectonic and TeX resources

Roppo installs Tectonic 0.17.0 from the official release for the host platform.
Archive SHA-256 digests are pinned in bin/latex/install.mjs. The resource index is pinned in bin/latex/bundle.mjs and the files needed by seed.tex and seed.bib are listed in bin/latex/seed.sha256. The upstream project
license is in docs/licenses/TECTONIC-LICENSE. Tectonic includes third-party
components under their respective licenses. The TeX Live macros and Fandol fonts
downloaded from the Tectonic bundle retain their respective licenses. Fandol is
available with source and license information at https://ctan.org/pkg/fandol.
Upstream https://github.com/tectonic-typesetting/tectonic/releases/tag/tectonic%400.17.0

## Workspace avatar engine

The original implementation notes identify the Grok Bot renderer as the reference for the avatar playback logic and motion data in `web/workspace-ui/src/engine/`. The Roppo filenames and API names are local to this project.

## Kaggle

The [Kaggle favicon](https://www.kaggle.com/static/images/favicon.ico) identifies the official Kaggle MCP connector. Kaggle retains its brand rights.
