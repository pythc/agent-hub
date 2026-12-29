import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ChatConversation } from '../src/chat.ts'
import type { DeliveryRow } from '../src/chat-delivery-links.ts'
import { configSchema } from '../src/config.ts'
import type { GoalEvidence } from '../src/goal-evidence.ts'
import type { GoalDelivery, VerificationRound } from '../src/goal-verification.ts'
import type { Model } from '../src/model.ts'
import type { RouterGoal } from '../src/router-goals.ts'
import { Runtime } from '../src/runtime.ts'
import { stableDigest } from '../src/sources.ts'

const owner = 'local-operator'
const roots = new Map<Runtime, string>()
afterEach(async () => {
  for (const [host, root] of roots) {
    await host.close()
    rmSync(root, {recursive:true, force:true})
  }
  roots.clear()
})

async function reviewed(kind: 'rule' | 'review' | 'artifact' = 'rule') {
  const name = kind === 'artifact' ? 'chart.png' : 'report.txt'
  const criterion = kind === 'review' ? {files:[name]} : {check:kind === 'artifact'
    ? {kind:'file_exists', path:name} : {kind:'text_contains', path:name, text:'Tested edition'}}
  const root = mkdtempSync(join(tmpdir(), 'delivery-checks-'))
  const config = configSchema.parse({
    stateDir: join(root, 'state'), port: 0, watchdog: {enabled:false},
    work: {network:false, sandboxDriver:'disabled', autoRecover:false},
    execution: {router:{mode:'host'}, management:{enabled:true}, workers:[{id:'review', backend:'codex'}]},
    sources: [{id:'local', kind:'local', cwd:root, allowedActors:['operator']}],
  })
  const model: Model = {async run(r) {
    const threadId = r.threadId ?? randomUUID(), turnId = randomUUID()
    r.onThread?.(threadId)
    r.onTurn?.(turnId)
    const input = JSON.parse(r.input)
    let result: unknown = {reply:''}
    if (input.kind === 'goal_verification') {
      for (const item of input.evidence) await r.onTool!('goal_evidence', {id:item.id}, 'read-' + item.id)
      result = {checks:input.criteria.map((c:{id:string; allowedEvidenceIds:string[]}) => ({criterionId:c.id, verdict:'passed',
        explanation:'Checked the retained report', evidenceIds:c.allowedEvidenceIds}))}
    } else if (r.role === 'worker') {
      writeFileSync(join(r.cwd, name), kind === 'artifact' ? Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR4nGP4/x8AAwAB//wl3FEAAAAASUVORK5CYII=', 'base64') : 'Tested edition')
      result = {state:'ready', summary:'Ready', reply:'Done', files:[name], question:null, handbacks:[]}
    }
    return {threadId, turnId, text:JSON.stringify(result)}
  }}
  const host = new Runtime(config, {model})
  roots.set(host, root)
  host.scopes.command({action:'scope.put', operationId:'setup', expectedRevision:0, scope:{
    id:'local-team', tenantId:'local', name:'Team', managers:[JSON.stringify(['local','operator'])],
    workerIds:['review'], sourceIds:['local'], backendIds:['codex'],
  }})
  const chat = host.chat.create(owner)
  const text = 'Create a verified report containing Tested edition'
  const {runId} = host.chat.send(chat.id, owner, {text, clientMessageId:randomUUID()})
  const scope = host.scopes.context(host.store.triggers.get(runId)!, 'local:chat:' + chat.id)!
  const start = host.goals.command({action:'start', operationId:'check-report', expectedRevision:0,
    title:'Verify report', objective:text, authorizationQuote:text, criteria:[
      {id:'report', description:'Verify the report', ...criterion},
    ], nodes:[{id:'review', title:'Check', instruction:text, workerId:'review', criterionIds:['report']}]}, scope) as RouterGoal
  await host.goals.advance()
  for (let i = 0; i < 240 && host.goals.get(start.id)?.state !== 'completed'; i++) {
    await host.tick()
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  const goal = host.goals.get(start.id)!
  expect(goal.state, goal.reason).toBe('completed')
  const ticketId = goal.taskIds[0]!
  const proposal = host.store.get<GoalDelivery>('goal-delivery', ticketId)!
  const round = host.store.get<VerificationRound>('goal-verification', goal.finalRoundId!)!
  const first = proposal.files![0]!
  const publish = (content:string, path = name) => {
    mkdirSync(dirname(join(root, path)), {recursive:true})
    writeFileSync(join(root, path), content)
    const files = host.chat.captureFiles(ticketId, root, [path])
    expect(host.chat.publishFiles(ticketId, files)).toBe(true)
    return files[0]!
  }
  const read = (id:string) => host.chat.deliveryEvidence(chat.id, owner, id)
  return {host, chat, runId, ticketId, goal, proposal, round, first, publish, read}
}

it('separates file checks from a passed task and from a later publication of the same path', async () => {
  const {first, publish, read} = await reviewed()
  const second = publish('Untested edition')
  expect(read(first).reviews).toMatchObject({inspected:true, acceptance:{state:'passed', cited:true}})
  expect(read(second).history.map(row => row.relation)).toEqual(['selected', 'path'])
  expect(read(second).reviews).toEqual({coverage:{state:'previous', deliveryId:first}})
  expect(read(first).reviews.coverage).toEqual({state:'passed', method:'program', rule:'text_contains'})
  expect(read(publish('Same name', 'other/report.txt')).reviews.coverage).toEqual({state:'unchecked'})
})


it('distinguishes a cited content review from the overall verdict and a digest inspection', async () => {
  const {first, read, publish, host, round, ticketId} = await reviewed('review')
  const next = publish('Next edition')
  host.chat.fileEvidence(ticketId, next)
  expect(read(first).reviews.coverage).toEqual({state:'passed', method:'agent'})
  expect(read(next).reviews).toEqual({inspected:true, coverage:{state:'previous', deliveryId:first}})
  const overall = round.checks.filter(check => check.criterionId === '__goal__')
  host.store.put('goal-verification', round.id, {...round, checks:overall})
  expect(read(first).reviews).toMatchObject({coverage:{state:'unchecked'}, acceptance:{state:'passed', scope:'task'}})
  expect(read(next).reviews).toEqual({inspected:true, coverage:{state:'unchecked'}})
})

it('matches retained binary evidence and stops reporting a check after its source is removed', async () => {
  const {first, read, publish, host, round} = await reviewed('artifact')
  const artifact = round.snapshot.evidence.find(e => e.kind === 'file')!.artifact!
  expect(read(first).reviews.coverage).toEqual({state:'passed', method:'program', rule:'file_exists'})
  const next = publish('Other bytes')
  expect(read(next).reviews.coverage).toEqual({state:'previous', deliveryId:first})
  host.store.db.prepare("DELETE FROM records WHERE kind='goal-artifact' AND id=?").run(artifact.id)
  expect(read(first).reviews.coverage).toEqual({state:'unknown'})
  expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
})

it('withholds results when the evidence reference, input, trigger or content no longer matches', async () => {
  const {host, round, first, read, publish} = await reviewed()
  const next = publish('Another edition')
  const set = (patch:Partial<VerificationRound>) => host.store.put('goal-verification',round.id,{...round, ...patch})
  const checks = round.checks.map(c => ({...c, evidenceIds:['unknown-id']}))
  set({checks})
  expect(read(first).reviews).toEqual({coverage:{state:'different'}, inspected:true})
  expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
  set({snapshot:{...round.snapshot, tasks:round.snapshot.tasks.map(t => ({...t, inputRevision:t.inputRevision+1}))}})
  expect(read(first).reviews.coverage).toEqual({state:'different'})
  set({triggerId:randomUUID()})
  expect(read(first).reviews).toEqual({coverage:{state:'unchecked'}, inspected:true})
  expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
  set({state:'failed', checks:round.checks.map(c => ({...c, verdict:'failed'}))})
  expect(read(first).reviews.coverage).toEqual({state:'failed', method:'program', rule:'text_contains'})
  expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
  for (const state of ['pending','running','insufficient','stale','errored'] as const) {
    set({state, checks:[]})
    expect(read(first).reviews.coverage).toEqual({state:['running','pending'].includes(state) ? state : 'unknown'})
    expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
  }
  set({})
  const bytes = host.store.db.prepare('UPDATE chat_delivery_bytes SET bytes=? WHERE id=?')
  bytes.run(Buffer.from('Edited edition'), first)
  expect(read(first).version.integrity).toBe('mismatch')
  expect(read(first).reviews.acceptance).toBeUndefined()
  expect(read(next).reviews).toEqual({coverage:{state:'unchecked'}})
})

it('requires the project test, captured file and integration snapshot to refer to the same commit', async () => {
  const {host, round, chat, proposal, ticketId, goal, first, read, publish} = await reviewed()
  const later = publish('Later report')
  const head = 'a'.repeat(40), base = 'b'.repeat(40)
  const sourceId = host.store.get<ChatConversation>('chat-conversation', chat.id)!.sourceId
  const project = {sourceId, base, integration:'review', triggerIds:[goal.triggerId], policy:{testCommand:'verify'}, reviewWaitMs:0}
  const test = {command:'verify', output:'private logs', exit:0}
  const receipt = {id:proposal.id, goalId:goal.id, ticketId, head, parents:[], test}
  const code = {ticketId, kind:'execution' as const, key:'project-commit', criterionIds:['report'],
    content:JSON.stringify({base, head, parents:[], test})}
  const signed = (row:Omit<GoalEvidence, 'id' | 'hash'>) => {
    const hash = stableDigest(row)
    return {...row, hash, id:'evidence-' + hash}
  }
  const snapshot = structuredClone(round.snapshot)
  snapshot.finalCommit = head
  snapshot.evidence.push(signed(code))
  const file = snapshot.evidence.find(e => e.kind === 'file')!
  const {id,hash,...body} = file
  Object.assign(file, signed({...body, commit:head}))
  const checks = round.checks.map(c => ({...c, evidenceIds:c.evidenceIds.map(i => i === id ? file.id : i)}))
  const finalRoundId = 'verify-' + stableDigest([goal.id,'goal',snapshot])
  host.store.put('router-goal',goal.id,{...goal, project, finalRoundId})
  host.store.put('goal-verification',finalRoundId,{...round, id:finalRoundId, snapshot, checks})
  host.store.put('project-commit',proposal.id,receipt)
  const reviews = read(first).reviews
  expect(reviews).toMatchObject({coverage:{state:'passed'}, project:{check:'passed', sha:head}})
  expect(JSON.stringify(reviews)).not.toContain('private logs')
  expect(read(later).reviews).toEqual({coverage:{state:'previous', deliveryId:first}})
  host.store.put('project-commit',proposal.id,{...receipt, head:'d'.repeat(40)})
  expect(read(first).reviews).toEqual({inspected:true, coverage:{state:'commit'}})
  expect(read(later).reviews).toEqual({coverage:{state:'unchecked'}})
  host.store.put('project-commit',proposal.id,{...receipt,test:{...test,exit:1}})
  expect(read(first).reviews).toEqual({inspected:true, coverage:{state:'different'}})
  host.store.put('project-commit',proposal.id,{...receipt, ticketId:randomUUID()})
  expect(read(first).reviews).toEqual({inspected:true, coverage:{state:'unknown'}})
})

it('keeps approvals, different turns and names outside the file check, and respects withdrawn grants', async () => {
  const {host, chat, goal, first, read, publish, ticketId} = await reviewed()
  const sameBytes = publish('Tested edition')
  expect(read(sameBytes).reviews).toEqual({coverage:{state:'previous', deliveryId:first}})
  const previous = host.store.get<DeliveryRow>('chat-delivery',first)!
  const {runId} = host.chat.send(chat.id,owner,{clientMessageId:randomUUID(), text:'A new turn'})
  const direct = host.chat.deliverDirect(runId,previous.name,Buffer.from('Tested edition'),previous.provenance!.pathKey)
  expect(read(direct.url.split('/').at(-1)!).reviews).toEqual({coverage:{state:'unchecked'}})
  const draft = host.chat.deliverText(runId, {name:previous.name,content:'Approval only',requireApproval:true})
  if (!('messageId' in draft)) throw Error('Expected draft')
  const approved = host.store.get<{fileReview:{fileId:string}}>('chat-message',draft.messageId)!.fileReview.fileId
  expect(() => read(approved)).toThrow('unavailable')
  host.chat.answerFileReview(chat.id,owner,draft.messageId,'approved')
  expect(read(approved).reviews).toEqual({coverage:{state:'unchecked'}, approvedAt:expect.any(Number)})

  const entryId = goal.entryId
  const grant = host.store.get<{revision:number}>('task-channel',stableDigest([ticketId,entryId]))!
  host.scopes.command({action:'task.channel',operationId:'withdraw-source',expectedRevision:grant.revision,
    ticketId,entryId,context:true,request:true,result:false})
  for (const id of [first,sameBytes]) {
    const row = read(id)
    expect(row.origin.taskId).toBeUndefined()
    expect(row.reviews).toEqual({coverage:{state:'unchecked'}})
  }
})


it('reads beyond one history page without writing or exposing hidden, reassigned or unpublished sources', async () => {
  const {host, goal, first, publish, read} = await reviewed()
  const newest = Array.from({length:17}, (_, i) => publish('New edition ' + i)).at(-1)!
  const changes = () => host.store.db.prepare('SELECT total_changes() AS n').get()!.n
  const before = changes()
  const view = read(newest)
  expect(view.history.some(item => item.id === first)).toBe(false)
  expect(view.reviews.coverage).toEqual({state:'previous', deliveryId:first})
  expect(changes()).toBe(before)

  host.store.put('router-goal',goal.id,{...goal, finalRoundId:undefined})
  expect(read(first).reviews.acceptance).toMatchObject({scope:'step', state:'passed'})
  const saved = host.store.get<DeliveryRow>('chat-delivery',first)!
  host.store.put('chat-delivery',first,{...saved,provenance:{...saved.provenance!,assignmentId:randomUUID()}})
  expect(read(first).reviews).toEqual({coverage:{state:'unchecked'}})
  expect(read(newest).reviews).toEqual({coverage:{state:'unchecked'}})
  host.store.put('chat-delivery',first,{...saved,published:false})
  expect(read(newest).reviews).toEqual({coverage:{state:'unchecked'}})
  host.store.put('chat-delivery',first,saved)
  const original = read(first).origin.messageId
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-message' AND id=?").run(original)
  expect(read(newest).reviews).toEqual({coverage:{state:'unchecked'}})
})
