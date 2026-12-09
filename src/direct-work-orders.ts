import { z } from 'zod'
import type { ChatMessage } from './chat.ts'
import { spec } from './direct-assistant-tools.ts'
import type { Store } from './store.ts'
import { key } from './vendor/dsh-core/ids.ts'
import type { Mandate, Ticket } from './vendor/dsh-core/model.ts'
import { appendAssignment } from './vendor/dsh-core/tickets.ts'

export const workOrderInput = z.strictObject({
  action: z.enum(['list', 'inspect', 'open', 'continue', 'reference', 'stop', 'wait']),
  ticketId: z.string().min(1).max(128).optional(),
  title: z.string().trim().min(1).max(160).optional(),
  slot: z.string().trim().min(1).max(64).default('primary'),
  relatedTo: z.string().min(1).max(128).optional(),
  separateReason: z.string().trim().min(1).max(240).optional(),
  revision: z.number().int().positive().optional(),
  question: z.string().trim().min(1).max(500).optional(),
  query: z.string().trim().min(1).max(160).optional(),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(25).default(8),
})
export const workOrderTool = spec('direct_work_order',
  'Find or inspect a personal work order, continue it, reference it without starting work, open a distinct deliverable, wait for a user decision, or record an explicit user stop. Use separate slots for independent requests in one message.',
  workOrderInput)

interface Order extends Ticket {
  conversationId: string
  revision: number
  relatedTo?: string
  separateReason?: string
}
interface Route {
  conversationId: string
  runId: string
  slot: string
  action: 'open' | 'continue' | 'reference' | 'stop'
  ticketId: string
  assignmentId?: string
}
export interface ArtifactVersion {
  versionId: string
  artifactId: string
  previousVersionId?: string
  conversationId: string
  ticketId: string
  runId: string
  assignmentId: string
  producerTaskId?: string
  name: string
  size: number
  sha256: string
  stage: 'draft' | 'delivered'
}
interface Principal { conversationId: string; mandate: Mandate }
type Authority = (runId: string) => Principal
const orderKind = 'direct-work-order'
const routeKind = 'direct-work-route'
export const versionKind = 'direct-artifact-version'
const unavailable = () => Error('This work order or artifact is unavailable in this conversation')

export class DirectWorkOrders {
  constructor(private store: Store, private authority: Authority, private assertFile: (version:ArtifactVersion) => void,
    private blocked: (kind:string,id:string,body:unknown) => boolean) {
    store.db.exec(`CREATE INDEX IF NOT EXISTS direct_order_conversation ON records(json_extract(body,'$.conversationId'), json_extract(body,'$.updatedAt') DESC) WHERE kind='direct-work-order';
      CREATE INDEX IF NOT EXISTS direct_route_run ON records(json_extract(body,'$.runId')) WHERE kind='direct-work-route';
      CREATE INDEX IF NOT EXISTS direct_version_ticket ON records(json_extract(body,'$.ticketId')) WHERE kind='direct-artifact-version';`)
  }

  private order(principal: Principal, id: string) {
    const order = this.store.get<Order>(orderKind, id)
    if (!order?.mandate || this.blocked(orderKind,id,order) || order.conversationId !== principal.conversationId ||
        order.mandate.actor.id !== principal.mandate.actor.id || order.mandate.actor.source !== principal.mandate.actor.source) throw unavailable()
    // A user stop can revoke the original turn. Only its scoped status is still discoverable.
    if (order.ended?.by !== 'human') {
      const origin = this.authority(order.origin.triggerId)
      if (origin.conversationId !== order.conversationId || origin.mandate.scope !== order.mandate.scope ||
          origin.mandate.actor.id !== order.mandate.actor.id || origin.mandate.actor.source !== order.mandate.actor.source) throw unavailable()
    }
    return order
  }

  private routes(runId: string): Route[] {
    return this.store.db.prepare("SELECT body FROM records WHERE kind='direct-work-route' AND json_extract(body,'$.runId')=?")
      .all(runId).map(row => JSON.parse(String(row.body)) as Route)
  }

  private card(order: Order) {
    return { ticketId: order.id, title: order.title, revision: order.revision, relatedTo: order.relatedTo,
      ...(order.ended?.by !== 'human' && {objective:order.mandate.scope.slice(0, 200)}),
      state: order.ended?.outcome ?? order.assignments.at(-1)?.report?.state ?? 'in_progress',
      canContinue: order.ended?.by !== 'human', updatedAt: order.updatedAt }
  }

  candidates(runId: string, quotedMessageId?: string, query?: string) {
    const principal = this.authority(runId)
    const saved = quotedMessageId && this.store.get<ChatMessage>('chat-message', quotedMessageId)
    const quoted = saved && !this.blocked('chat-message',saved.id,saved) ? saved : undefined
    const pinned = quoted && quoted.conversationId === principal.conversationId && quoted.runId ? this.routes(quoted.runId) : []
    const quotedFiles = quoted && quoted.conversationId === principal.conversationId ? quoted.deliveries ?? [] : []
    const files = quotedFiles.flatMap(file => {
      try { return [this.version(runId, file.id)] } catch { return [] }
    })
    const rows = this.store.db.prepare(`SELECT id FROM records WHERE kind='direct-work-order' AND json_extract(body,'$.conversationId')=?
      AND (?='' OR instr(lower(json_extract(body,'$.title')),lower(?))>0 OR id=?)
      ORDER BY json_extract(body,'$.updatedAt') DESC, id LIMIT 24`).all(principal.conversationId, query ?? '', query ?? '', query ?? '')
    const anchored = new Set(files.length ? files.map(f => f.ticketId) : pinned.map(r => r.ticketId))
    return [...new Set([...anchored, ...rows.map(row => String(row.id))])].flatMap(id => {
      try {
        const order = this.order(principal, id)
        return [{ ...this.card(order), ...(anchored.has(id) && { quoted: true }),
          ...(files.some(v => v.ticketId === id) && { quotedVersions: files.filter(v => v.ticketId === id).map(v => v.versionId) }) }]
      } catch { return [] }
    }).slice(0, 12)
  }

  act(runId: string, args: unknown) {
    const input = workOrderInput.parse(args)
    const principal = this.authority(runId)
    const message = this.store.get<ChatMessage>('chat-message','user:'+runId)
    const quote = message?.quote?.messageId
    if (input.action === 'list') return this.candidates(runId, quote, input.query)
    if (input.action === 'inspect') {
      const order = this.order(principal, input.ticketId ?? '')
      const rows = this.store.db.prepare("SELECT id FROM records WHERE kind='direct-artifact-version' AND json_extract(body,'$.ticketId')=? ORDER BY rowid DESC LIMIT ? OFFSET ?")
        .all(order.id,input.limit+1,input.offset)
      const versions = rows.slice(0,input.limit).flatMap(row => {
        try { return [this.version(runId, String(row.id))] } catch { return [] }
      })
      const recentRequests = order.inputs.filter(input => input.kind === 'trigger').slice(-6).flatMap(input => {
        try {
          if (this.authority(input.triggerId).conversationId !== principal.conversationId) return []
          const trigger = this.store.triggers.get(input.triggerId)
          return trigger ? [{ at: input.at, text: trigger.text.slice(0, 400) }] : []
        } catch { return [] }
      })
      return { ...this.card(order), attention:order.attention, recentRequests, assignments: order.assignments.slice(-8), versions,
        ...(rows.length>input.limit && { nextOffset:input.offset+input.limit }) }
    }
    if (input.action === 'wait') {
      return this.store.atomic(() => {
        const route = this.deliveryRoute(runId, input.slot)
        if (!route || !input.question || (input.ticketId && input.ticketId !== route.ticketId)) throw Error('Choose an assigned slot and supply the question')
        const order = this.order(principal, route.ticketId)
        const assignment = order.assignments.at(-1)!
        if (assignment.id !== route.assignmentId) throw Error('A newer assignment owns this work order')
        if (order.attention?.question === input.question && order.attention.triggerId === runId) return this.card(order)
        if (input.revision !== undefined && input.revision !== order.revision) throw Error('Work order changed. Inspect it and retry.')
        const at = new Date().toISOString()
        order.attention = { id: key('attention', route.assignmentId), triggerId: runId, question: input.question }
        assignment.report = { state: 'waiting', at, summary: input.question }
        this.save(order, at)
        return this.card(order)
      })
    }
    const action = input.action
    return this.store.atomic(() => {
      const routeId = key('direct-route', runId, input.slot)
      const previous = this.store.get<Route>(routeKind, routeId)
      if (previous) {
        const order = this.order(principal, previous.ticketId)
        if (previous.action !== action || (input.ticketId && previous.ticketId !== input.ticketId) ||
            (action === 'open' && (order.title !== input.title || order.relatedTo !== input.relatedTo || order.separateReason !== input.separateReason))) {
          throw Error('This turn already routed the requested slot. Inspect its work order or use a separate slot for another intent.')
        }
        return { ...this.card(order), assignmentId: previous.assignmentId }
      }
      const at = new Date().toISOString()
      const id = action === 'open' ? key('direct-order', runId, input.slot) : input.ticketId ?? ''
      if (action === 'open' && (!input.title || input.ticketId)) throw Error('Opening a work order requires a title')
      if (action === 'open' && !input.relatedTo && !input.separateReason) {
        const prior = this.candidates(runId, quote, input.title)
        if (prior.some(candidate => candidate.quoted || candidate.title === input.title))
          throw Error('An existing order matches the quote or title. Continue it, or provide relatedTo or a separateReason for an independent deliverable.')
      }
      if (input.relatedTo) {
        if (action !== 'open') throw Error('relatedTo applies to a new deliverable')
        this.order(principal, input.relatedTo)
      }
      const order: Order = action === 'open' ? {
        id, title: input.title!, conversationId: principal.conversationId, revision: 0, relatedTo: input.relatedTo, separateReason:input.separateReason,
        mandate: principal.mandate, decisionId: routeId, origin: { triggerId: runId, triggerIds: [runId] },
        channels: [], assignments: [], inputs: [], undelivered: [], createdAt: at, updatedAt: at,
      } : this.order(principal, id)
      if (input.revision !== undefined && input.revision !== order.revision) throw Error('Work order changed. Inspect it and retry.')
      const route: Route = { runId, slot: input.slot, conversationId: principal.conversationId, action, ticketId: id }
      if (action === 'continue' || action === 'open') {
        if (order.ended?.by === 'human') throw Error('The user stopped this work order')
        if (this.routes(runId).some(r => r.ticketId === id && r.assignmentId)) throw Error('This turn already has an assignment on that work order')
        if (order.ended) order.inputs.push({ id: key('resumed', runId, id), kind: 'resumed', triggerId: runId, at })
        delete order.ended
        delete order.attention
        const assignment = appendAssignment(order, at)
        Object.assign(assignment, { state: 'running', startedAt: at })
        route.assignmentId = assignment.id
        order.inputs.push({ id: key('input', runId, id), kind: 'trigger', human: true, triggerId: runId, at, deliveredAt: at, readAt: at, deliveredTo: assignment.id })
      } else if (action === 'stop') {
        delete order.attention
        order.ended = { by: 'human', outcome: 'stopped', at }
      }
      if (action !== 'reference') this.save(order, at)
      this.store.put(routeKind, routeId, route)
      return { ...this.card(order), assignmentId: route.assignmentId }
    })
  }

  private save(order: Order, at: string) {
    order.revision++
    order.updatedAt = at
    this.store.put(orderKind, order.id, order)
  }

  settle(runId: string, reason: 'completed' | 'failed' | 'stopped') {
    this.store.atomic(() => {
      const at = new Date().toISOString()
      for (const route of this.routes(runId)) {
        if (!route.assignmentId) continue
        const order = this.store.get<Order>(orderKind, route.ticketId)
        const assignment = order?.assignments?.find(a => a.id === route.assignmentId)
        if (!order || !assignment || assignment.state === 'ended') continue
        const waiting = reason === 'completed' && assignment.report?.state === 'waiting'
        Object.assign(assignment, { state: 'ended', endedAt: at, endedReason: waiting ? 'waiting' : reason,
          ...(!waiting && {report:{ state: reason === 'completed' ? 'ready' : reason === 'failed' ? 'failed' : 'dropped', summary: reason, at }}) })
        if (!waiting && assignment.id === order.assignments.at(-1)?.id && order.ended?.by !== 'human' && reason !== 'failed')
          order.ended = { at, by: reason === 'stopped' ? 'human' : 'executor', outcome: reason }
        this.save(order, at)
      }
    })
  }

  onlyStoppedAssignments(runId:string) {
    const working=this.routes(runId).filter(route=>route.assignmentId)
    return working.length>0 && working.every(route=>this.store.get<Order>(orderKind,route.ticketId)?.ended?.by==='human')
  }

  deliveryRoute(runId: string, slot?: string, implicit = false, preferredTicket?: string) {
    const principal = this.authority(runId)
    const routes = this.routes(runId).filter(r => r.assignmentId && (slot === undefined || r.slot === slot))
    const preferred = preferredTicket ? routes.find(route=>route.ticketId===preferredTicket) : undefined
    const route = preferred ?? (routes.length === 1 ? routes[0] : undefined)
    if (!route) {
      if (slot === undefined && (!routes.length || implicit)) return undefined
      throw Error('Choose the work order slot for this file')
    }
    const order = this.order(principal, route.ticketId)
    if (order.ended?.by === 'human' || order.assignments.find(a => a.id === route.assignmentId)?.state !== 'running')
      throw Error('This work order assignment is closed')
    return { ticketId: route.ticketId, assignmentId: route.assignmentId! }
  }

  version(runId: string, id: string): ArtifactVersion {
    const principal = this.authority(runId)
    const version = this.store.get<ArtifactVersion>(versionKind, id)
    if (!version?.sha256 || this.blocked(versionKind,id,version) || version.conversationId !== principal.conversationId) throw unavailable()
    const order = this.order(principal, version.ticketId)
    const origin = this.authority(version.runId)
    if (origin.conversationId !== principal.conversationId ||
        origin.mandate.actor.id !== principal.mandate.actor.id || origin.mandate.actor.source !== principal.mandate.actor.source ||
        !order.assignments.some(a => a.id === version.assignmentId)) throw unavailable()
    this.assertFile(version)
    return version
  }
}
