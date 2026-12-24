import type { RouterDispatch } from '../router-handoff.ts'
import type { Runtime } from '../runtime.ts'
import { MessageSource, stableDigest, type DeliveryBinding } from '../sources.ts'
import type { OutboundMessage } from '../vendor/dsh-core/index.ts'
import { workerProfiles } from '../worker-pool.ts'

type Playback = { text: string; authorize(): void }
export interface VoiceCall {
  expires: number
  next: string
  previous?: { path: string; xml: string; authorize?(): void }
  turn: number
  triggerId?: string
  waitingSince?: number
  lastReminder?: number
  retried?: boolean
  replies: Map<string, Playback>
}

/** Only a verified inbound call can open a playback destination. No outbound calls. */
export class TwilioVoiceSource extends MessageSource {
  readonly calls = new Map<string, VoiceCall>()

  prune() {
    for (const [id, call] of this.calls) if (call.expires <= Date.now()) this.calls.delete(id)
  }

  async close() { this.calls.clear() }

  // Each public call gets a private Router scope. A caller can request work from
  // the configured team but cannot configure Workers or manage other calls.
  receiveSpeech(host: Runtime, principal: string, thread: string, speech: string) {
    const call = this.calls.get(thread)!
    const sourceId = this.config.id
    const namespace = 'twilio-voice:number:' + principal
    const scopeId = '@voice:' + stableDigest([sourceId, namespace, thread])
    const input = { id: thread + '-' + (call.turn + 1), thread, scope: thread, text: speech, addressed: true }
    const triggerId = sourceId + ':' + input.id
    host.store.atomic(() => {
      const identity = host.store.get<{ namespace: string }>('source-identity', sourceId)
      if (identity && identity.namespace !== namespace) throw Error('Voice number changed')
      if (!identity) host.store.put('source-identity', sourceId, {
        sourceId, namespace, provider: this.config.kind, principal, type: 'number', revision: 1, verifiedAt: Date.now(),
      })
      if (!call.turn) {
        if (host.store.get('management-scope', scopeId)) throw Error('Call already used')
        const workers = workerProfiles(host.config)
        const { router, roles, backend } = host.config.execution
        host.scopes.command({ action: 'scope.put', operationId: 'scope:' + scopeId, expectedRevision: 0, scope: {
          id: scopeId, tenantId: scopeId, name: 'Twilio Voice', managers: ['@operator'], memoryEnabled: false,
          sourceIds: [sourceId], workerIds: workers.map(w => w.id),
          backendIds: [...new Set([router?.backend ?? roles.router ?? backend, ...workers.map(w => w.backend)])],
        } })
        host.scopes.command({ action: 'entry.bind', operationId: 'entry:' + scopeId, expectedRevision: 0,
          scopeId, sourceId, accountNamespace: namespace, nativeId: thread, privateActor: JSON.stringify([sourceId, 'caller']) })
      }
      host.receive(sourceId, 'caller', input)
      host.routerIngress.authority(triggerId, sourceId + ':' + thread)
    })
    call.triggerId = triggerId
    call.turn++
    call.waitingSince = Date.now()
    call.lastReminder = call.waitingSince
    call.replies.clear()
  }

  // A progress update can precede the actual Worker report by many seconds.
  // Keep the same turn open until the Router has read the assigned work.
  pendingReports(host: Runtime, call: VoiceCall) {
    const dispatch = host.store.get<{ discussion: string; items: RouterDispatch[] }>('router-dispatch', 'router:' + call.triggerId)
    return dispatch?.items.some(item => {
      if (item.kind !== 'assign') return false
      const report = host.store.tickets.get(item.id)?.assignments.at(-1)?.report
      const read = host.store.get<{ at: string }>('router-report-read', dispatch.discussion + ':' + item.id)
      return !report || read?.at !== report.at
    })
  }

  async deliver(message: OutboundMessage, binding?: DeliveryBinding) {
    const call = this.calls.get(message.channel.thread)
    if (!call || call.expires <= Date.now() || !call.triggerId || !binding || binding.trigger?.id !== call.triggerId ||
        message.channel.source !== this.config.id || message.kind !== 'reply') throw Error('Voice turn is no longer available')
    binding.authorize()
    binding.signal?.throwIfAborted()
    // Acceptance into this call's queue is not a provider or playback receipt.
    call.replies.set(message.id, { text: message.text, authorize: binding.authorize })
  }
}
