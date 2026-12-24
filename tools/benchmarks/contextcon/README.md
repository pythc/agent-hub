# ContextCon Challenge 8 · Token comparison

On this fixed pair, **total tokens increased 10.60%**. The archive task used fewer tokens. Two background summaries cost more than the shorter history saved on the seven-turn task. All eight expected labels matched in each arm.

## Results

A fresh llama.cpp process per arm, off → on. Cached input is a subset of input. Total is input plus output. Change uses the off total as denominator.

| Task | Input | Cached input | Output | Total | Change |
|---|---:|---:|---:|---:|---:|
| Archive inspection | 2,646 → 1,027 | 0 → 0 | 2 → 2 | 2,648 → 1,029 | −61.14% |
| Seven-turn handoff | 9,318 → 11,992 | 7,194 → 8,563 | 15 → 230 | 9,333 → 12,222 | +30.95% |
| **Combined** | **11,964 → 13,019** | **7,194 → 8,563** | **17 → 232** | **11,981 → 13,251** | **+10.60%** |

[Raw UsageLedger steps and answers](results.jsonl) include 8 off and 10 on Responses requests. The two summary requests consumed 1,734 and 2,524 tokens. One checkpoint was adopted. The final turn dropped from 2,106 to 737 tokens. That saved 1,369 foreground tokens against 4,258 summary tokens. Combined uncached input went from 4,770 to 4,456. These are local server counters. They imply no specific hosted billing change.

## What changes

[run.mjs](run.mjs) drives Roppo's Direct tool presentation, connector manager and ApiModel with synthetic evidence. The host fixes tool order and paging. Qwen generates every answer and summary. This isolates context delivery from model planning. The [Meko integration](../../../docs/guides/meko.md) has a separate live test. Neither arm sends data to Meko.

| Mechanism | Off | On |
|---|---|---|
| Shared reads | Two concurrent reads from equivalent team scopes | `ConnectorManager.shareReads` coalesces them into one source execution. Both arms verify equal copies and present one. |
| Progressive loading | All 21 fixture schemas | `withDirectToolSurface` with `toolDiscovery: codex` advertises four controls and loads the requested schema via `tool_search`. Both also receive backend recall. |
| Cache identity | No explicit identity | One stable `prompt_cache_key` and matching `session-id` per thread, checked on every request. llama.cpp can reuse prefixes in both arms. |
| Background compaction | Off | `opencode` with a 1,900-token logical window on the handoff task to exercise precomputation and adoption. The server context stays at 16,384. Wait for background work after each turn so usage is complete. |
| Result receipts | Full register | Direct retains the long result. The prompt includes the receipt and first 180 characters via `tool_result`. The requested code is in the header. |

The raw baseline bypasses the Direct presentation wrapper because setting discovery to off alone still defers schemas and retains large results. This compares mechanisms together against a full-context baseline. It does not compare two default product releases. The host schedules the two consumers and passes the resulting evidence as input, so there is no inference charge for choosing tools. These controlled tasks measure header extraction and following the latest label. They do not establish independent contributions, autonomous team performance, long-term recall accuracy or general savings. With longer delays, different page locations, larger models or longer continuations, results can change.

## Reproduce

Recompute and check the saved table offline with Node.js.

```sh
node tools/benchmarks/contextcon/report.mjs
```

For inference use the project dependencies and a CPU build of [llama.cpp b13000](https://github.com/ggml-org/llama.cpp/releases/tag/b13000). The recorded run used Linux x64, Node 24.22.3, Qwen3-0.6B Q4_K_M, four threads, one slot, reasoning off, seed 42 and temperature 0. Use a model file with SHA-256 `9acfc1e001311f34b4252001b626f2e466d592a42065f66571bff3790d4e1b14`. The exact [split file source](https://github.com/jiegengxiangjianxue/llm-models/tree/5070154a515400439fdfe04dec1f12157ea06ab3/models) is a third-party mirror. Concatenate all 24 qwen06b_q4 parts in order, 00 through 23, and check the hash. The mirror's manifest lists only the first six parts.

```sh
npm ci --ignore-scripts --no-audit
npm ci --prefix packages/harness --ignore-scripts --no-audit
export MODEL=/absolute/path/to/Qwen3-0.6B-Q4_K_M.gguf
export LLAMA_SERVER=/absolute/path/to/llama-server
echo "9acfc1e001311f34b4252001b626f2e466d592a42065f66571bff3790d4e1b14  $MODEL" | sha256sum -c -
bash tools/benchmarks/contextcon/pair.sh > /tmp/roppo-pair.jsonl
node tools/benchmarks/contextcon/report.mjs /tmp/roppo-pair.jsonl
```

The runner needs a free loopback port 17991 and curl. It starts and stops its own server for each arm and creates a fresh temporary SQLite store per task. `ApiModel.onUsage` feeds `UsageLedger.record` with one ID per inference, including background work. Missing input or output, mismatched request counts and wrong answers fail validation. Missing cache telemetry stays unknown. Model output lengths and prefix reuse may vary across builds and machines, even at temperature zero.
