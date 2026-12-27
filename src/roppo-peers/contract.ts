import { z } from 'zod'

// Type-only imports on the client. Invitations are explicitly requested, never part of an inventory.
export const peerLabel = z.string().trim().min(1).max(60).refine(s => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s))
export const peerScopes = z.strictObject({
  send: z.boolean(), stop: z.boolean(), agent: z.boolean(), history: z.boolean(), workspace: z.boolean().optional(),
}).refine(s => !s.workspace || s.send)
export type PeerScopes = z.infer<typeof peerScopes>
const route = z.union([
  z.strictObject({ deviceId: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/) }),
  z.strictObject({ localPort: z.number().int().min(1024).max(65535) }),
])
export type PeerRoute = z.infer<typeof route>
const id = z.string().uuid()
const at = z.number().int().nonnegative()
const runId = z.string().min(1).max(500)
const verification = z.string().regex(/^\d{6}$/)
const approve = z.enum(['ask','full'])
const invitation = z.string().trim().min(1).max(4096)
const operations = [
  z.strictObject({ action: z.literal('refresh') }),
  z.strictObject({ action: z.literal('view'), conversation: id, before: z.number().int().positive().optional() }),
  z.strictObject({ action: z.literal('send'), conversation: id, operationId: id, text: z.string().trim().min(1).max(12_000) }),
  z.strictObject({ action: z.literal('stop'), conversation: id, operationId: id, runId }),
  z.strictObject({ action: z.literal('receipt'), operationId: id }),
] as const
export const peerOperation = z.discriminatedUnion('action', operations)
export type PeerAgentCommand = z.infer<typeof peerOperation>
export type PeerWrite = Extract<PeerAgentCommand, { action: 'send' | 'stop' }>
// The host, never the model, adds an operation ID and pins the selected
// peer revision before asking for approval.
const destination = { peerId: id, revision: z.string().min(1) }
export const peerWriteIntent = z.discriminatedUnion('action', [
  operations[2].extend(destination), operations[3].extend(destination),
])
export const peerCommand = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('invite'), name: peerLabel, scopes: peerScopes,
    conversations: z.array(id).min(1).max(20).refine(ids => new Set(ids).size === ids.length),
    hours: z.number().int().min(1).max(720),
  }),
  z.strictObject({ action: z.literal('preview'), invitation }),
  z.strictObject({ action: z.literal('pair'), invitation, controller: peerLabel, route, agent: z.boolean() }),
  z.strictObject({ action: z.literal('decide'), id, accept: z.boolean(), verification }),
  z.strictObject({ action: z.literal('revoke'), id }),
  z.strictObject({ action: z.literal('forget'), id }),
  // Local operator only. None of these actions belongs to peerOperation or to an agent.
  z.strictObject({ action: z.literal('receipt_history'), direction: z.enum(['sent', 'received']),
    id: id.optional(), operationId: id.optional(), before: z.number().int().positive().safe().optional() }),
  z.strictObject({ action: z.literal('export_receipt'), id, operationId: id }),
  z.strictObject({ action: z.literal('import_receipt'), id, operationId: id, proof: z.string().trim().min(1).max(4096) }),
  operations[0].extend({ id }), operations[1].extend({ id }), operations[2].extend({ id }),
  operations[3].extend({ id }), operations[4].extend({ id }),
])
export type PeerCommand = z.infer<typeof peerCommand>

export const peerOffer = z.strictObject({
  id, name: peerLabel, expiresAt: at, connectBy: at, scopes: peerScopes, count: z.number().int().min(1).max(20),
  fingerprint: z.string().regex(/^[A-F0-9]{16}$/), port: z.number().int().min(1024).max(65535),
})
export type PeerOffer = z.infer<typeof peerOffer>
export const peerState = z.enum(['pending','active','denied','expired','revoked','unavailable'])
export interface PeerDevice extends PeerOffer {
  state: z.infer<typeof peerState>
  route: PeerRoute
  controller: string
  agent: boolean
  verification?: string
  lastSeen?: number
  issue?: string
}
export interface PeerGrant extends PeerOffer {
  state: PeerDevice['state'] | 'invited'
  conversations: string[]
  controller?: string
  controllerFingerprint?: string
  verification?: string
  lastSeen?: number
}
export const peerConversation = z.strictObject({
  id, title: z.string().max(256), agentName: z.string().max(100).optional(),
  executionMode: z.enum(['direct','team']), updatedAt: at,
})
export type PeerConversation = z.infer<typeof peerConversation>
export const remoteState = z.strictObject({
  state: peerState, verification: verification.optional(),
  conversations: z.array(peerConversation).max(20), unavailable: z.number().int().min(0).max(20),
  approval: approve.optional(),
})
export interface PeerSnapshot {
  peer: PeerDevice
  conversations: PeerConversation[]
  unavailable: number
  approval?: 'ask' | 'full'
}
const runState = z.enum(['running','queued','paused','cancelled','cancel_requested','blocked','waiting','completed','failed'])
export type PeerRunState = z.infer<typeof runState>
export const peerTranscript = z.strictObject({
  conversation: peerConversation,
  run: z.strictObject({ id: runId, createdAt: at, state: runState }).optional(),
  pending: z.number().int().nonnegative(),
  approval: approve,
  canSend: z.boolean().optional(),
  sendIssue: z.enum(['peer_scope','peer_approval_required','peer_input_pending','peer_busy']).optional(),
  messages: z.array(z.strictObject({
    sequence: at, runId, role: z.enum(['user','assistant']), at, text: z.string().max(12_000),
    status: z.enum(['complete','streaming','interrupted','failed']), truncated: z.boolean().optional(),
    remotePeer: z.literal(true).optional(),
  }).refine(message => !message.remotePeer || message.role === 'user')).max(24),
  before: z.number().int().positive().optional(),
}).refine(view => (view.canSend === false) === !!view.sendIssue)
export type PeerTranscript = z.infer<typeof peerTranscript>
export const peerIssue = z.enum([
  'peer_network_disabled','peer_account_required','peer_invalid','peer_unavailable','peer_expired',
  'peer_revoked','peer_denied','peer_route_changed','peer_device_unavailable','peer_offline',
  'peer_unverified','peer_already_paired','peer_not_ready','peer_scope','peer_conversation_unavailable',
  'peer_approval_required','peer_input_pending','peer_run_changed','peer_operation_conflict',
  'peer_receipt_unknown','peer_send_failed','peer_busy','peer_not_sent',
])
export type PeerIssue = z.infer<typeof peerIssue>
export const peerReceiptFields = z.strictObject({
  id, operationId: id, conversation: id, action: z.enum(['send','stop']), agent: z.boolean(),
  state: z.enum(['accepted','stopped','unknown','rejected']), runId: runId.optional(),
  at: at.max(8_640_000_000_000_000), issue: peerIssue.optional(),
})
// Successful operations are only meaningful for the matching action and run.
export const peerReceipt = peerReceiptFields.refine(row => {
  if (row.action === 'stop' && !row.runId) return false
  return row.state === 'unknown' || row.state === 'rejected' ||
    (!!row.runId && !row.issue && row.state === (row.action === 'send' ? 'accepted' : 'stopped'))
})
export type PeerReceipt = z.infer<typeof peerReceipt>
export interface PeerReceiptPage {
  incomplete?: number
  receipts: PeerReceipt[]
  next?: number
}
export interface PeerInventory {
  incompleteReceipts?: number
  offlineReceipts?: boolean
  network: boolean
  name: string
  upgradeOnSend?: boolean
  approval: 'ask' | 'full'
  conversations: PeerConversation[]
  devices: { id: string; label: string; enabled: boolean; checkOnly: boolean }[]
  grants: PeerGrant[]
  peers: PeerDevice[]
  receipts: PeerReceipt[]
  received: PeerReceipt[]
}
export class PeerError extends Error {
  constructor(readonly code: PeerIssue, readonly status = 409) { super(code) }
}
export function requirePeer(value: unknown, code: PeerIssue, status?: number): asserts value {
  if (!value) throw new PeerError(code, status)
}
