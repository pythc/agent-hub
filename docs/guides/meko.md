# Shared memory for a Direct team

A team lead can save a sourced fact for a named member to find later, even in a new chat using the same template. Only explicit `team_memory` operations contact Meko. Ordinary chats, temporary assistants, personal notebooks and managed Router memory keep their existing paths.

## Connect one team

1. [Start Meko](https://github.com/yugabyte/meko/tree/meko-v1.20261215.0#connect-an-agent). Use `meko agent connect` to check the MCP URL. Use a dedicated datapack for this team and copy its ID from Meko. The pack is the sharing boundary. Search covers every agent in it, including other clients that can access that pack.
2. Put the client token in the host process environment. For local Meko, run `export MEKO_TOKEN="$(meko token)"` in the shell that starts Roppo. Keep credentials out of JSON, templates and prompts.
3. Merge this fragment into the host configuration. Set `owner` to the Roppo account ID (`local-operator` for the local fallback) and `teamId` to the top-level template ID. Use a trusted template. All of that owner's chats using this ID share the pack, including different versions of the template.

```json
{
  "execution": {
    "direct": {
      "meko": {
        "enabled": true,
        "owner": "local-operator",
        "teamId": "research-experiment-team",
        "datapackId": "REPLACE_WITH_TEAM_DATAPACK_ID",
        "endpoint": "http://127.0.0.1:7777/mcp",
        "tokenEnv": "MEKO_TOKEN"
      }
    }
  }
}
```

4. Start the host with these settings. Load the [matching template](../../examples/teams/research-experiment-team.yaml) in a new Direct chat. If using tool allowlists, include `team_memory`. Try asking the lead to save a public finding and have a named member look it up before repeating the work.

The endpoint and environment variable above are the defaults. Non-loopback endpoints require HTTPS. The integration is off when omitted. Set `enabled` to `false` or remove the block to turn it off. Keep the same owner, team and datapack fields if toggling in place. Disabling access or deleting local history leaves existing Meko data intact. Manage its retention in Meko. Prior results may also remain in existing chat history.

## What goes over the wire

The host uses [Meko's Streamable HTTP contract](https://github.com/yugabyte/meko/blob/meko-v1.20261215.0/src/meko/docs/api.md#mcp-at-mcp) with Bearer authentication. On each call it opens a bounded MCP session, reconnects via `conversation_create` with a stable session ID per chat and role path, and supplies the configured datapack. Search can create a conversation record in Meko. The host sends hashed routing IDs and the requested text. It never bulk uploads chat history. Choose a trusted endpoint and keep private data out of both queries and saved facts.

| Team tool arguments | Operation |
|---|---|
| `{"action":"save","text":"Plover opens in February per bulletin 52."}` | `memory_add` stores the fact verbatim. The usual Direct approval mode applies. |
| `{"action":"search","text":"When does Plover open?"}` | `memory_search` returns up to five matches with IDs and up to 2,000 characters each. Verify matches against sources. |

Offline, no-external-delivery, file-only delegation and planning restrictions disable access, as does `work.network: false`. The host checks grants again during dispatch. An outage produces a tool error. Check Meko before retrying an unconfirmed save. No local fallback claims success.

## Live smoke test

With dependencies installed, set `MEKO_TOKEN` and explicitly select an **isolated scratch pack**. The test uses a scripted host model, runs a Direct lead and a delegated researcher, and leaves a synthetic bulletin in that pack. It checks both ID and text through a real MCP server. Omit the smoke variables during normal test runs.

```sh
ROPPO_MEKO_SMOKE_ENDPOINT=http://127.0.0.1:7777/mcp \
ROPPO_MEKO_SMOKE_PACK=YOUR_SCRATCH_PACK_ID \
node_modules/.bin/vitest run tests/direct-harness.spec.ts -t 'shares a Meko fact'
```

The separate [token experiment](../../tools/benchmarks/contextcon/README.md) exercises Roppo's context controls with fixed evidence.
