import { createHash } from 'node:crypto'
import type { DeliveryCoverage, DeliveryEvidence } from '../web/shared/delivery-evidence.ts'
import type { ChatConversation } from './chat.ts'
import { projectEvidence } from './chat-commit-evidence.ts'
import type { DeliveryRow } from './chat-delivery-links.ts'
import type { ArtifactVersion } from './goal-artifacts.ts'
import type { GoalEvidence } from './goal-evidence.ts'
import type { GoalDelivery, VerificationRound } from './goal-verification.ts'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'

type Reviews = DeliveryEvidence['reviews']
type Version = DeliveryEvidence['version']
const unchecked: DeliveryCoverage = {state:'unchecked'}
const unknown: DeliveryCoverage = {state:'unknown'}
const different: DeliveryCoverage = {state:'different'}
const commit: DeliveryCoverage = {state:'commit'}

// Call only after taskSource authorizes this exact ticket, conversation and
// displayed turn. A delegated goal's own trigger may be an internal follow-up.
export function reviewSource(host: Runtime, file: DeliveryRow) {
  const {ticketId} = file
  if (!ticketId) return
  const proposal = host.store.get<GoalDelivery>('goal-delivery', ticketId)
  if (!proposal || proposal.ticketId !== ticketId || !Array.isArray(proposal.files) ||
      !proposal.files.every(id => typeof id === 'string' && id) ||
      host.memory.cleanup.blocked('goal-delivery', ticketId, proposal)) return
  const owner = host.scopes.ownership(ticketId)
  if (owner?.ticketId !== ticketId || owner.scopeId !== proposal.scopeId ||
      (owner.dataRevision ?? 1) !== proposal.inputRevision || !proposal.assignmentId ||
      host.store.tickets.get(ticketId)?.assignments.at(-1)?.id !== proposal.assignmentId) return
  const goal = host.goals.get(proposal.goalId)
  if (!goal || goal.id !== proposal.goalId || goal.scopeId !== proposal.scopeId ||
      goal.triggerId !== proposal.triggerId || !goal.taskIds.includes(ticketId) ||
      !host.store.get('router-route', goal.triggerId)) return
  try {
    if (host.taskAuthority(ticketId)?.parentTrigger !== proposal.triggerId) return
    // Validate current grant, authorizing inputs and history fences without
    // re-running acceptance against a potentially changed working tree.
    host.goals.context(goal)
  } catch { return }
  const node = goal.nodes?.find(item => item.ticketId === ticketId)
  if (node) return {proposal, files:proposal.files, goal, node}
}

type Source = NonNullable<ReturnType<typeof reviewSource>>

function fileResult(host: Runtime, source: Source, version: Version, evidence: GoalEvidence,
  round: VerificationRound): DeliveryCoverage {
  const {goal, node, proposal} = source
  const {artifact, content, key} = evidence
  if (evidence.missing || !Array.isArray(evidence.criterionIds)) return unknown
  if (artifact) {
    if (artifact.internal) return unknown
    if (artifact.ticketId !== proposal.ticketId || artifact.goalId !== goal.id ||
        artifact.nodeId !== node.id || artifact.path !== key || artifact.sha256 !== version.sha256 ||
        artifact.size !== version.size) return different
    const saved = host.store.get<ArtifactVersion>('goal-artifact', artifact.id)
    if (!saved || host.memory.cleanup.blocked('goal-artifact', artifact.id, saved) ||
        stableDigest(saved) !== stableDigest(artifact)) return unknown
  } else {
    if (typeof content !== 'string') return unknown
    if (Buffer.byteLength(content) !== version.size ||
        createHash('sha256').update(content).digest('hex') !== version.sha256)
      return content.includes('\ufffd') ? unknown : different
  }

  // An overall verdict or a citation to the execution log can cover many
  // outputs. Require a criterion for this path and a citation to these bytes.
  const criteria = host.verification.criteria(goal, round.nodeId ? node : undefined)
    .filter(item => item.check?.path === key || item.files.includes(key))
  if (!criteria.length) return unchecked
  if (round.state === 'pending' || round.state === 'running') return {state:round.state}
  if (round.state !== 'passed' && round.state !== 'failed') return unknown
  const checks = round.checks.filter(check => evidence.criterionIds.includes(check.criterionId) &&
    criteria.some(item => item.id === check.criterionId) && check.evidenceIds.includes(evidence.id))
  if (!checks.length) {
    const otherFile = round.checks.some(check => check.method === 'program' &&
      criteria.some(item => item.id === check.criterionId && item.check?.path === key))
    return otherFile ? different : unchecked
  }
  const failed = checks.some(check => check.verdict === 'failed')
  if (!failed && checks.some(check => check.verdict !== 'passed')) return unknown
  const methods = new Set(checks.map(check => check.method))
  const method = methods.size === 2 ? 'both' : checks[0]!.method
  const rules = new Set(criteria.flatMap(item => item.check?.path === key &&
    checks.some(check => check.criterionId === item.id && check.method === 'program') ? [item.check.kind] : []))
  return {state:failed ? 'failed' : 'passed', method,
    ...(method === 'program' && rules.size === 1 && {rule:[...rules][0]})}
}

function fromRound(host: Runtime, chat: ChatConversation, file: DeliveryRow, version: Version,
  source: Source, reviews: Reviews): DeliveryCoverage {
  const {goal, node, proposal} = source
  const {ticketId} = proposal
  const index = source.files.indexOf(file.id)
  if (index < 0) return unchecked
  const {id, at, ...body} = proposal
  if (id !== stableDigest(body) || source.files.lastIndexOf(file.id) !== index) return different
  const roundId = goal.finalRoundId ?? node.roundId
  if (!roundId) {
    reviews.project = projectEvidence(host, chat, proposal)
    return unchecked
  }
  const round = host.store.get<VerificationRound>('goal-verification', roundId)
  if (!round || host.memory.cleanup.blocked('goal-verification', roundId, round) ||
      round.id !== roundId || round.goalId !== goal.id || round.scopeId !== goal.scopeId ||
      round.entryId !== goal.entryId || round.triggerId !== goal.triggerId ||
      round.nodeId !== (goal.finalRoundId ? undefined : node.id) || !round.ticketIds.includes(ticketId)) return unchecked
  const {snapshot, checks} = round
  const task = snapshot.tasks.find(item => item.ticketId === ticketId)
  if (!task) return unknown
  if (task.reportHash !== stableDigest(proposal) || task.assignmentId !== proposal.assignmentId ||
      task.inputRevision !== proposal.inputRevision) return different
  const evidence = snapshot.evidence.filter(item => item.ticketId === ticketId)
  const execution = evidence.find(item => item.kind === 'execution' && item.key === 'host-execution')
  if (!execution) return unknown
  const copy = JSON.parse(execution.content)?.chatDeliveries?.[index]
  if (!copy?.sha256 || !copy.name || !Number.isSafeInteger(copy.bytes)) return unknown
  if (copy.sha256 !== version.sha256 || copy.name !== file.name || copy.bytes !== file.size) return different
  const item = evidence.find(row => row.kind === 'file' && row.key === file.originalPath)
  const code = evidence.find(row => row.kind === 'execution' && row.key === 'project-commit')
  const project = goal.project && projectEvidence(host, chat, proposal)
  if (goal.project) {
    if (!project || !code) return unknown
    const saved = JSON.parse(code.content)
    if (!saved?.head || !saved.base || (!round.nodeId && item && !item.commit)) return unknown
    if (saved.head !== project.sha || saved.base !== goal.project.base ||
        (item?.commit && item.commit !== project.sha) ||
        (!round.nodeId && node.id === goal.project.integration && snapshot.finalCommit !== project.sha)) return commit
    const receipt = host.projectCode.receipt(proposal.id)
    if (!receipt || receipt.error) return unknown
    if (stableDigest(receipt.parents) !== stableDigest(saved.parents) ||
        stableDigest(receipt.test ?? null) !== stableDigest(saved.test ?? null) ||
        (receipt.test && receipt.test.command !== goal.project.policy.testCommand)) return different
  } else if (code || item?.commit || snapshot.finalCommit) return commit

  // Only use immutable, host-generated references. Do not turn stale, partial
  // or malformed historical records into successful current checks.
  if (roundId !== 'verify-' + stableDigest([goal.id, round.nodeId ?? 'goal', snapshot])) return different
  const ids = new Set(snapshot.evidence.map(item => item.id))
  if (ids.size !== snapshot.evidence.length ||
      checks.some(check => !check.evidenceIds.every(id => ids.has(id)))) return different
  if (!['pending','running','passed','failed','insufficient','stale','errored'].includes(round.state) ||
      !Number.isFinite(round.finishedAt ?? round.at) ||
      checks.some(check => !check.evidenceIds.length || !['program','agent'].includes(check.method))) return unknown
  if (round.state === 'passed' && (!checks.length || checks.some(check => check.verdict !== 'passed'))) return unknown
  const coverage = item ? fileResult(host, source, version, item, round) : unchecked
  if (coverage.state === 'different' || (coverage.state === 'unknown' && round.state === 'passed')) return coverage
  reviews.acceptance = {
    scope: round.nodeId ? 'step' : 'task', at: round.finishedAt ?? round.at, state: round.state,
    cited: checks.some(check => check.evidenceIds.includes(execution.id)),
  }
  if (project && coverage.state !== 'unknown') reviews.project = project
  return coverage
}

export function deliveryChecks(host: Runtime, chat: ChatConversation, file: DeliveryRow, version: Version,
  worker: boolean, source?: Source): Reviews {
  if (version.integrity === 'mismatch') return {coverage:different}
  if (version.integrity === 'missing' || !version.sha256) return {coverage:unknown}
  const result: Reviews = {coverage:unchecked}
  if (!worker) return result
  try {
    const inspection = host.store.get<{ticketId:string; fileId:string; content:string}>('chat-file-inspection', file.id)
    if (inspection) {
      if (inspection.ticketId !== file.ticketId || inspection.fileId !== file.id ||
          host.memory.cleanup.blocked('chat-file-inspection', file.id, inspection)) return result
      const read = JSON.parse(inspection.content)
      if (!read?.sha256 || !Number.isSafeInteger(read.bytes)) return {coverage:unknown}
      if (read.sha256 !== version.sha256 || read.bytes !== file.size || read.name !== file.name) return {coverage:different}
      result.inspected = true
    }
    if (source) result.coverage = fromRound(host, chat, file, version, source, result)
  } catch { return {coverage:unknown} }
  return result
}
