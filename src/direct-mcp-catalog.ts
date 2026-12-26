import { z } from 'zod'
import { ToolNotExecutedError } from '#roppo-harness'
import { stableDigest } from './sources.ts'
import { environmentRevision } from './connector-transport.ts'
import { spec } from './direct-assistant-tools.ts'
import type { ToolConnection } from './connector-config.ts'
import type { ChatConversation } from './chat.ts'
import type { Runtime } from './runtime.ts'
import type { ToolResult } from './chat-permissions.ts'

const id = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const search = z.strictObject({
  query: z.string().trim().max(200).optional(),
  server: id.optional(),
  evidence: z.boolean().optional(),
  offset: z.number().int().nonnegative().optional(),
})
const scope = z.enum(['session', 'agent', 'project', 'team'])
const manage = z.strictObject({
  server: id,
  action: z.enum(['install', 'enable', 'disable', 'remove', 'share', 'recommend']),
  scope: scope.optional(),
  target: z.string().min(1).max(160).optional(),
  tools: z.array(z.string().min(1).max(200)).min(1).max(150).optional(),
  reason: z.string().trim().min(1).max(240).optional(),
})
export const catalogTools = [
  spec(
    'mcp_search',
    'Search available MCP servers, including uninstalled ones. Pass server for static details, evidence=true for recent shared reads. No process starts. Use connector_tool_search for live schemas.',
    search,
  ),
  spec(
    'mcp_manage',
    'Install a catalog server (approval handled here); enable only restores disabled grants. Session includes eligible assistants, agent is private. Share to scope or named Roppo chat ID (target); recommend grants nothing. Use returned connection for connector_tool_search/call.',
    manage,
  ),
]
export const catalogPrefix = 'catalog:'
type Scope = z.infer<typeof scope>
type Context = { chat: ChatConversation; run: string; assistant?: string; team?: string; teamRevision?: string }
type Binding = { scope: Scope; subject: string }
type Grant = Binding & {
  server: string
  version: string
  tools: string[]
  status: 'enabled' | 'disabled' | 'removed'
  revision: number
}
type Approval = (
  args: Record<string, unknown>,
  facts: Record<string, string>,
  apply: () => Promise<ToolResult>,
) => Promise<ToolResult>
const key = (server: string, binding: Binding) => stableDigest([server, binding.scope, binding.subject])
const kind = 'direct-mcp-grant'
const fail = (message: string): never => {
  throw new ToolNotExecutedError(message)
}
const result = (data: unknown): ToolResult => ({
  success: true,
  contentItems: [{ type: 'inputText', text: JSON.stringify(data) }],
})

// All identities are host-derived. A team name, display name or model-supplied cwd is not a principal.
function bindings({ chat, assistant, team, teamRevision }: Context): Binding[] {
  const who = [chat.owner, chat.sourceId, chat.actor]
  const local = [...who, chat.id, chat.roppoEpoch ?? 0]
  const rows: Binding[] = [
    { scope: 'agent', subject: stableDigest([...local, assistant ?? null]) },
    { scope: 'session', subject: stableDigest(local) },
  ]
  if (team) rows.push({ scope: 'team', subject: stableDigest([...who, chat.project ?? chat.id, team, teamRevision]) })
  if (chat.project) rows.push({ scope: 'project', subject: stableDigest([...who, chat.project]) })
  return rows
}
function version(def: ToolConnection) {
  return stableDigest([def, environmentRevision(def)])
}
function allowed(def: ToolConnection, actor: Context) {
  return actor.assistant ? (def.assistantReadTools ?? []) : def.allowedTools
}

export class DirectMcpCatalog {
  // Coalesce the proposed grant only. Tool calls, evidence and write receipts stay per actor.
  private readonly pending = new Map<string, Promise<ToolResult>>()
  constructor(private readonly host: Runtime) {}

  private entry(server: string) {
    const catalog = this.host.config.mcpCatalog
    const def = catalog && Object.hasOwn(catalog, server) ? catalog[server] : undefined
    return def?.enabled && this.host.config.work.network ? def : undefined
  }
  private records(ctx: Context, server: string, def: ToolConnection) {
    const stamp = version(def)
    return bindings(ctx).flatMap((b) => {
      const grant = this.host.store.get<Grant>(kind, key(server, b))
      return grant && grant.version === stamp && grant.status !== 'removed' ? [grant] : []
    })
  }
  access(ctx: Context, server: string): (ToolConnection & { grantId: string }) | undefined {
    const def = this.entry(server)
    if (!def) return
    const grants = this.records(ctx, server, def).filter((g) => g.status === 'enabled')
    const tools = allowed(def, ctx).filter((t) => grants.some((g) => g.tools.includes(t)))
    if (!tools.length) return
    return {
      ...def,
      grantId: stableDigest(grants.map((g) => [g.subject, g.revision])),
      allowedTools: tools,
      readOnlyTools: def.readOnlyTools?.filter((t) => tools.includes(t)),
      // A private parent binding must not leak into implicit or explicitly pinned reads.
      // A child using its own private binding still needs the host read allowlist.
      assistantReadTools: def.assistantReadTools?.filter((t) =>
        tools.includes(t) && (!!ctx.assistant || grants.some((g) => g.scope !== 'agent' && g.tools.includes(t))),
      ),
    }
  }
  // A private binding, even on the same server, cannot authorize sharing a result.
  sharedBinding(ctx: Context, server: string, tool: string) {
    const def = this.entry(server)
    if (!def?.assistantReadTools?.includes(tool)) return
    const grants = this.records(ctx, server, def).filter(
      (g) => g.scope !== 'agent' && g.status === 'enabled' && g.tools.includes(tool),
    )
    if (grants.length) return stableDigest(grants.map((g) => [g.version, g.subject, g.revision]))
  }
  connections(ctx: Context) {
    return Object.keys(this.host.config.mcpCatalog ?? {})
      .filter((s) => this.access(ctx, s))
      .map((s) => catalogPrefix + s)
  }
  private target(ctx: Context, id: string) {
    const chat = this.host.store.get<ChatConversation>('chat-conversation', id)
    if (
      !chat ||
      chat.archived ||
      chat.deletedAt ||
      !chat.roppoProfile ||
      chat.roppoDelivery ||
      chat.owner !== ctx.chat.owner ||
      chat.sourceId !== ctx.chat.sourceId ||
      chat.actor !== ctx.chat.actor
    )
      return fail('Choose a named personal Roppo under the same owner and source.')
    return bindings({ chat, run: ctx.run })[0]!
  }
  search(ctx: Context, args: unknown, recent?: (server: string) => unknown) {
    const { server, query, evidence, offset = 0 } = search.parse(args)
    // A provider can supply both an exact selection and its original search terms.
    const terms = server
      ? []
      : (query
          ?.toLowerCase()
          .split(/[\s,，/]+/)
          .filter((t) => t && t !== 'mcp') ?? [])
    const hits = Object.keys(this.host.config.mcpCatalog ?? {})
      .sort()
      .flatMap((name) => {
        const def = this.entry(name)
        if (!def || (server && name !== server)) return []
        const tools = allowed(def, ctx)
        const text = [name, def.label, ...tools].join(' ').toLowerCase()
        if (!tools.length || (terms.length && !terms.some((term) => text.includes(term)))) return []
        const own = bindings(ctx)[0]!
        const rec = this.host.store.get<{ version: string }>('direct-mcp-recommendation', key(name, own))
        const records = this.records(ctx, name, def)
        const active = this.access(ctx, name)
        const disabled = records.find((g) => g.status === 'disabled')
        const next = disabled ? { action: 'enable', scope: disabled.scope } : { action: 'install', scope: 'session' }
        return [
          {
            server: name,
            label: def.label?.slice(0, 160),
            transport: def.transport.kind,
            ...(active
              ? { connection: catalogPrefix + name }
              : {
                  status: disabled ? 'disabled' : 'not_installed',
                  request: { tool: 'mcp_manage', server: name, ...next },
                }),
            ...(rec?.version === version(def) && { recommended: true }),
            grants: records.map((g) => ({ scope: g.scope, status: g.status })),
            toolCount: tools.length,
          },
        ]
      })
    if (!server)
      return result({
        servers: hits.slice(offset, offset + 8),
        ...(hits.length > offset + 8 && { nextOffset: offset + 8 }),
      })
    if (!hits.length) return fail('MCP server unavailable in this catalog.')
    const def = this.entry(server)!
    const tools = allowed(def, ctx),
      transport = def.transport
    const refs = transport.kind === 'http' ? transport.headerEnv : transport.kind === 'stdio' ? transport.env : {}
    return result({
      ...hits[0],
      ...(evidence && recent && { untrustedReads: recent(server) }),
      scopes: bindings(ctx).map((b) => b.scope),
      credentialsRequired: !!Object.keys(refs).length,
      credentialsReady: Object.values(refs).every((ref) => !!process.env[ref]),
      tools: tools
        .slice(offset, offset + 12)
        .map((name) => ({
          name,
          readOnly: !!def.readOnlyTools?.includes(name),
          delegable: !!def.assistantReadTools?.includes(name),
        })),
      ...(tools.length > offset + 12 && { nextOffset: offset + 12 }),
    })
  }

  async manage(current: () => Context, args: unknown, approve: Approval, signal: AbortSignal) {
    signal.throwIfAborted()
    const input = manage.parse(args)
    const { server, action, target } = input
    const ctx = current()
    const def = this.entry(server)
    if (!def || !allowed(def, ctx).length) return fail('MCP server unavailable to this actor.')
    const stamp = version(def)
    const scope = input.scope ?? (target ? 'agent' : 'session')
    if (target && (scope !== 'agent' || !['share', 'recommend'].includes(action)))
      return fail('Target is only for agent share or recommend.')
    const resolve = (actor: Context) =>
      target ? this.target(actor, target) : bindings(actor).find((b) => b.scope === scope)
    const binding = resolve(ctx)
    if (!binding) return fail('Scope unavailable in this context.')
    const index = key(server, binding)
    const prior = this.host.store.get<Grant>(kind, index)
    const existing = prior?.version === stamp && prior.status !== 'removed' ? prior : undefined
    const source = this.access(ctx, server)
    if (action === 'recommend') {
      if (!target || !source || input.tools)
        return fail('Recommend an active service to a named Roppo. No tools are transferred.')
      this.host.store.put('direct-mcp-recommendation', index, { version: stamp })
      return result({ server, recommended: true, granted: false })
    }
    if (action === 'share' && !source) return fail('Only active tools can be shared.')
    if (!existing && !['install', 'share'].includes(action))
      return fail('Not installed at this scope. Use mcp_manage action=install for initial approval.')
    if (existing && ctx.assistant && existing.tools.some((t) => !allowed(def, ctx).includes(t)))
      return fail('This grant includes parent-only tools.')
    const status = action === 'remove' ? 'removed' : action === 'disable' ? 'disabled' : 'enabled'
    if (input.tools && !['share', 'install'].includes(action)) return fail('Use install to change the allowed tools.')
    const tools = [
      ...new Set(input.tools ?? (action === 'share' ? source!.allowedTools : (existing?.tools ?? allowed(def, ctx)))),
    ].sort()
    if (tools.some((t) => !allowed(def, ctx).includes(t) || (action === 'share' && !source!.allowedTools.includes(t))))
      return fail('Tool outside the grant.')
    if (action === 'share' && existing && existing.tools.some((t) => !tools.includes(t)))
      return fail('Sharing cannot replace a broader grant.')
    const transport = def.transport
    if (status === 'enabled' && (transport.kind === 'stdio' || transport.kind === 'http')) {
      const refs = transport.kind === 'stdio' ? transport.env : transport.headerEnv
      if (Object.values(refs).some((ref) => !process.env[ref]))
        return fail('Missing host credentials. Ask the operator to configure this catalog entry.')
    }
    const summary = () =>
      result({
        server,
        scope,
        status,
        ...(target && { target }),
        ...(!target && this.access(current(), server) && { connection: catalogPrefix + server }),
        ...(!ctx.assistant && !target && status === 'enabled' && {
          sharedReadTools: (this.access(current(),server)?.assistantReadTools ?? []).slice(0, 8),
        }),
        toolCount: tools.length,
      })
    if (existing && status === existing.status && stableDigest(tools) === stableDigest(existing.tools)) return summary()
    const revision = prior?.revision ?? 0
    const proposal = { server, ...binding, status, tools, version: stamp, revision }
    const flight = stableDigest([ctx.run, proposal])
    // A late sibling should not ask again after the same request was declined.
    if (
      this.host.permissions
        .forChat(ctx.chat.id)
        .some(
          (p) =>
            p.actor.runId === ctx.run &&
            p.tool === 'mcp_manage' &&
            p.phase === 'denied' &&
            p.args.subject === binding.subject &&
            p.args.server === server &&
            p.args.revision === revision &&
            p.args.version === stamp &&
            p.args.status === status &&
            stableDigest(p.args.tools) === stableDigest(tools),
        )
    )
      return resultOfRefusal('denied')
    const other = this.pending.get(flight)
    if (other) {
      let stop!: () => void
      const cancelled = new Promise<never>((_, reject) => {
        stop = () => reject(signal.reason)
        signal.addEventListener('abort', stop, { once: true })
      })
      const reply = await Promise.race([other, cancelled]).finally(() => signal.removeEventListener('abort', stop))
      signal.throwIfAborted()
      if (!reply.success || reply.permission) return resultOfRefusal(reply.permission)
      if (this.host.store.get<Grant>(kind, index)?.revision !== revision + 1)
        return fail('Grant changed. Check mcp_search.')
      return summary()
    }
    const facts = {
      action,
      server,
      scope,
      version: stamp,
      transport: def.transport.kind,
      ...(scope === 'project' && ctx.chat.project && { project: ctx.chat.project }),
      ...(scope === 'team' && ctx.team && { team: ctx.team }),
      ...(transport.kind === 'http' && { origin: new URL(transport.url).origin }),
      readOnly: tools.every((t) => def.readOnlyTools?.includes(t)) ? 'yes' : 'no',
      delegable: tools.filter((t) => def.assistantReadTools?.includes(t)).join(', '),
      ...(def.label && { label: def.label }),
      tools: tools.join(', '),
      ...(target && { target }),
      ...(input.reason && { reason: input.reason }),
    }
    const operation = approve({ ...proposal, action, ...(target && { target }) }, facts, async () => {
      signal.throwIfAborted()
      const now = current(),
        live = this.entry(server)
      if (
        !live ||
        stamp !== version(live) ||
        resolve(now)?.subject !== binding.subject ||
        (action === 'share' && !tools.every((t) => this.access(now, server)?.allowedTools.includes(t)))
      )
        return fail('The MCP deployment, subject or source grant changed during approval.')
      this.host.store.atomic(() => {
        if ((this.host.store.get<Grant>(kind, index)?.revision ?? 0) !== revision)
          return fail('Concurrent MCP change. Review the current grant.')
        this.host.store.put(kind, index, { ...proposal, revision: revision + 1 })
      })
      return summary()
    })
    this.pending.set(flight, operation)
    try {
      return await operation
    } finally {
      this.pending.delete(flight)
    }
  }
}

function resultOfRefusal(permission: ToolResult['permission']): ToolResult {
  return {
    success: false,
    permission,
    contentItems: [{ type: 'inputText', text: 'Shared MCP request was not granted.' }],
  }
}
