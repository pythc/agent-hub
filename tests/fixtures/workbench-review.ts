/**
 * Loopback-only workbench fixture with the real API adapter, tool dispatcher, approvals,
 * file edits, immutable deliveries and SQLite host. No model credentials are required.
 * Run npm run build:workspace first, then node --import tsx tests/fixtures/workbench-review.ts.
 * The private directory must be fresh. Pass it to tests/browser/workbench-review.py.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { Socket } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import type { HarnessTurnAudit } from '../../src/backends/harness-turn-store.ts'
import type { ChatConversation } from '../../src/chat.ts'
import { configSchema } from '../../src/config.ts'
import { fileDigest } from '../../src/direct-files.ts'
import { peerReceipt } from '../../src/roppo-peers/contract.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'

const { values, positionals } = parseArgs({
  options: { help: { type: 'boolean' }, peers: { type: 'boolean' }, comparison: { type: 'boolean' }, 'draft-patches': { type: 'boolean' },
    steering: { type: 'boolean' }, 'approval-target': { type: 'string' }, 'drop-ack': { type: 'boolean' } },
  allowPositionals: true,
})
if (values.help) {
  console.log('node --import tsx tests/fixtures/workbench-review.ts [--peers] [--comparison] [--draft-patches] [--steering] [fresh-private-directory]')
  console.log('Use --steering to wait for the test driver between local model steps.')
  console.log('Use --draft-patches to propose a third edit of notes.md on the next local turn.')
  console.log('Use --peers only to exercise pairing between two local fixtures with work.network enabled.')
  console.log('Use --peers --approval-target <fixture conversation UUID> to arm one fixed remote approval.')
  console.log('Use --peers --drop-ack on the receiving fixture to disconnect after accepting that message.')
  process.exit(0)
}
assert(positionals.length <= 1, 'Expected one optional private directory')
const target = values['approval-target']
if (target !== undefined) assert(values.peers && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(target))
if (values.steering) assert(!values.peers && !values.comparison && !values['draft-patches'])
if (values['draft-patches']) assert(!values.peers && !values.comparison)
if (values['drop-ack']) assert(values.peers && !target)
const requested = positionals[0] && resolve(positionals[0])
mkdirSync(requested ? dirname(requested) : '.local', { recursive: true, mode: 0o700 })
if (requested) mkdirSync(requested, { mode: 0o700 })
const root = realpathSync(requested || mkdtempSync('.local/workbench-review-'))
const workspace = join(root, 'workspace')
mkdirSync(workspace)
const initial = Array.from({length:60}, (_, i) => 'line-' + (i + 1) + '\n').join('')
const first = initial.replace('line-3\n', 'REVISION-A\n')
const second = first.replace('line-10\n', 'REVISION-B\n').replace('line-50\n', 'REVISION-C\n')
writeFileSync(join(workspace, 'notes.md'), initial)
writeFileSync(join(workspace, 'checklist.md'), 'Review edits and verify each delivery.\n')

function call(id: string, name: string, args: unknown) {
  return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
}
const read = (id:string, path:string) => call(id, 'direct_read', { path })
const patch = (id:string, old:string, changes:[number,string][]) => call(id, 'file_patch', {
  path: 'notes.md', revision: fileDigest(old),
  edits: changes.map(([line, replacement]) => ({ oldText:'line-'+line+'\n', newText:replacement+'\n' })),
})
const deliver = (id:string) => call(id, 'direct_deliver', { path:'notes.md' })
const review = [
  [read('read-first', 'checklist.md'), read('read-missing', 'missing.md'), read('read-again', 'checklist.md')],
  [patch('edit-a', initial, [[3, 'REVISION-A']])],
  [deliver('deliver-a')],
  [patch('edit-bc', first, [[10, 'REVISION-B'], [50, 'REVISION-C']])],
  [deliver('deliver-bc')],
  '已交付两版 notes.md。未找到 missing.md，请确认文件名。',
]
let replies: (ReturnType<typeof call>[] | string)[] = []
let remoteApproval: (() => ReturnType<typeof call>[]) | undefined
let count = 0
let steeringStep: number | undefined
const model = createServer(async (req, res) => {
  res.setHeader('Content-Type', 'application/json')
  if (req.method === 'GET' && req.url === '/v1/models') {
    res.end(JSON.stringify({ data:[{id:'workbench-fixture'}] }))
    return
  }
  if (req.method !== 'POST' || req.url !== '/v1/chat/completions') {
    res.writeHead(404).end()
    return
  }
  // No generic model behavior, external APIs or arbitrary user-issued tools.
  for await (const _ of req) { /* discard prompt */ }
  if (steeringStep !== undefined) {
    // Only the test driver releases these fixed mock responses. Exercise
    // the ordinary admission queue and transport without a timing race.
    const gate = join(root,'step-' + ++steeringStep)
    const deadline = Date.now() + 60_000
    while (!res.destroyed && Date.now() < deadline && !existsSync(gate)) await delay(35)
    if (res.destroyed) return
    if (!existsSync(gate)) { res.writeHead(503).end(); return }
  }
  const response = replies.shift() ?? remoteApproval?.() ?? '已收到本地演示消息。'
  const calling = typeof response !== 'string'
  const message = calling
    ? { role:'assistant', content:null, tool_calls:response }
    : { role:'assistant', content:response }
  const input = 2400 + (++count * 115)
  res.end(JSON.stringify({
    choices:[{ finish_reason:calling ? 'tool_calls' : 'stop', message }],
    usage:{prompt_tokens:input, completion_tokens:34, total_tokens:input+34, prompt_tokens_details:{cached_tokens:1500}},
  }))
})
await new Promise<void>((ready, reject) => {
  model.once('error', reject)
  model.listen(0, '127.0.0.1', ready)
})
const address = model.address()
assert(address && typeof address === 'object')
const config = configSchema.parse({
  stateDir:join(root,'state'), port:0,
  backends:{fixture:{kind:'openai-chat',baseUrl:'http://127.0.0.1:'+address.port+'/v1',model:'workbench-fixture'}},
  work:{sandboxDriver:'disabled',network:values.peers === true},
  execution:{backend:'fixture',router:{mode:'assessment'},workers:[]},
  sources:[{id:'local',kind:'local',cwd:workspace,allowedActors:['operator'],workspace:{mode:'source'}}],
})
const runtime = new Runtime(config)
if (values['drop-ack']) {
  // Only the first accepted assistant send loses its response. Admission, persistence and lookup stay real.
  const receive = runtime.peers.receive.bind(runtime.peers)
  runtime.peers.receive = async (socket, raw) => {
    const reply = await receive(socket, raw)
    const receipt = peerReceipt.safeParse((reply.body as {data?: unknown}).data)
    if (receipt.success && receipt.data.agent && receipt.data.action === 'send' && receipt.data.state === 'accepted') {
      runtime.peers.receive = receive
      assert(socket instanceof Socket)
      socket.destroy()
    }
    return reply
  }
}
const host = await serve(runtime, {clientHome:join(root,'client-home')})
async function stop() {
  host.server.closeAllConnections()
  await host.shutdown()
  model.closeAllConnections()
  await new Promise<void>(resolve => model.close(() => resolve()))
}
process.once('SIGTERM', stop)
process.once('SIGINT', stop)

async function seed() {
  const {url} = host
  const authorization = 'Bearer '+readFileSync(host.tokenPath,'utf8').trim()
  const setup = await fetch(url+'/account/setup', {
    method:'POST', headers:{authorization,origin:url,'content-type':'application/json'},
    body:JSON.stringify({username:'workbench-review',displayName:'工作台验证',password:randomUUID(),remember:false}),
  })
  assert.equal(setup.status, 201)
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const identity = await (await fetch(url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
  const owner = identity.user.id
  const create = () => runtime.chat.create(owner,{cwd:workspace,sourceId:'local'},'direct').id
  const send = (id:string,text:string) => runtime.chat.send(id,owner,{text,clientMessageId:randomUUID()}).runId
  const pending = (id:string) => runtime.permissions.forChat(id).filter(p=>p.phase==='pending')
  const direct = create()
  replies = [...review]
  const run = send(direct,'核对清单并交付两版记录')
  const started = Date.now()
  let accepted = 0
  while (true) {
    const job = runtime.store.db.prepare('SELECT state,error FROM jobs WHERE id=?').get('direct:'+run)
    if (job?.state === 'done') break
    assert(job && ['pending','running','background','blocked'].includes(String(job.state)),String(job?.error))
    assert(Date.now()-started < 60000,'The workbench fixture did not finish its scripted edit')
    for (const item of pending(direct)) {
      assert.equal(item.actor.runId,run)
      assert.equal(item.tool,'file_patch')
      assert.equal(item.facts.path,'notes.md')
      assert.equal(item.facts.revision,fileDigest(accepted ? first : initial))
      assert(accepted < 2)
      runtime.chat.answerApproval(direct,owner,item.id,'accept')
      accepted++
    }
    await delay(30)
  }
  assert.equal(accepted,2)
  const checkpoints = runtime.chat.checkpoints(direct,owner).records
  const reads = checkpoints.filter(c=>c.tool?.name==='direct_read')
  assert.deepEqual(reads.map(c=>c.tool?.state).sort(),['completed','completed','failed'])
  const snapshot = runtime.chat.view(direct,owner)
  const timing = runtime.store.list<{turns:{harnessAudit?:HarnessTurnAudit}[]}>('backend-thread')
    .flatMap(thread=>thread.turns.flatMap(turn=>turn.harnessAudit?.toolTimings??[]))
  assert.deepEqual(timing.map(t=>t.callId), review.flatMap(batch=>typeof batch==='string' ? [] : batch.map(c=>c.id)))
  const edits = snapshot.messages.flatMap(m=>m.fileChanges??[])
  assert.equal(edits.length,2)
  assert.match(runtime.chat.workerPatch(direct,owner,edits[0]!.id!).text,/\+REVISION-A/)
  assert.match(runtime.chat.workerPatch(direct,owner,edits[1]!.id!).text,/\+REVISION-B[\s\S]+@@[\s\S]+\+REVISION-C/)
  const files = snapshot.messages.flatMap(m=>m.deliveries??[])
  assert.equal(files.length,2)
  assert.deepEqual(files.map(f=>Buffer.from(runtime.chat.delivery(direct,owner,f.id).bytes).toString()),[first,second])
  assert.equal(readFileSync(join(workspace,'notes.md'),'utf8'), initial)
  assert.equal(readFileSync(join(await runtime.chat.prepareWorkbench(direct,owner),'notes.md'),'utf8'), second)

  async function complete(conversation:string) {
    const until = Date.now()+60000
    while(runtime.chat.view(conversation,owner).run?.state!=='completed') {
      assert(Date.now()<until,'Could not complete the example conversation')
      await delay(40)
    }
  }

  // Tied timestamps exercise old-history ordering without hundreds of model invocations.
  function appendRows(conversationId:string, count:number, prefix:string, label:string) {
    const createdAt = Date.now()
    runtime.store.atomic(()=>{
      const conversation=runtime.store.get<ChatConversation>('chat-conversation',conversationId)!
      for(let i=1;i<=count;i++){
        const id=prefix+i
        runtime.store.put('chat-message',id,{id,sequence:conversation.sequence+i,conversationId,runId:prefix,createdAt,
          text:label+' '+String(i).padStart(3,'0'),role:'user',status:'complete'})
      }
      runtime.store.put('chat-conversation',conversationId,
        {...conversation,sequence:conversation.sequence+count,updatedAt:createdAt})
    })
  }

  const history = create()
  appendRows(history,136,'review-point-','归档记录')
  runtime.chat.update(history,owner,{title:'长会话检查点'})

  // Hide one real completed turn beyond two pages, so opening it must reveal a history gap.
  const archive = create()
  replies = [[deliver('archive-initial')], '已交付归档记录的原始版本。']
  send(archive,'交付最早的记录')
  await complete(archive)
  const archived=runtime.chat.view(archive,owner).messages.flatMap(m=>m.deliveries??[])
  assert.equal(archived.length,1)
  assert.equal(Buffer.from(runtime.chat.delivery(archive,owner,archived[0]!.id).bytes).toString(),initial)
  appendRows(archive,240,'archive-point-','后续消息')
  // The native conversation filter must fit its column even with a long option.
  runtime.chat.update(archive,owner,{title:'交付最早的记录并核对长会话中保留的工作区文件与完整执行历史'})
  const latest=runtime.chat.view(archive,owner)
  assert(latest.hasMore && latest.messages.at(-1)?.text==='后续消息 240')
  assert(!latest.messages.some(m=>m.deliveries?.length))

  // The command runner normally disables rename detection. Keep uncommon Git formats
  // and a write/revert pair on their own clearly labelled synthetic conversation.
  const edges = create()
  const example = send(edges,'补丁格式示例')
  await complete(edges)
  const record = (id:string, raw:string) => runtime.chat.recordWorkerPatch('direct:'+example,id,raw)
  const header = 'diff --git a/revert.txt b/revert.txt\n--- a/revert.txt\n+++ b/revert.txt\n@@ -1 +1 @@\n'
  record('add', header+'-before\n+after\n')
  record('undo', header+'-after\n+before\n')
  record('unusual', [
    'diff --git a/old.md b/renamed.md','similarity index 100%','rename from old.md','rename to renamed.md',
    'diff --git a/pixel.png b/pixel.png','Binary files a/pixel.png and b/pixel.png differ',
    'diff --git a/long.ts b/long.ts','--- a/long.ts','+++ b/long.ts','@@ -1 +1 @@',
    '-old','+'+'x'.repeat(600)+'END-OF-LONG-LINE','\\ No newline at end of file','',
  ].join('\n'))

  // Repeated, non-project first questions on the two local fixture model IDs.
  // Exercise real intake, retries/usage, message links and failure filters.
  if (values.comparison) {
    for (let i=0; i<6; i++) {
      const model = i%2 ? 'fixture-alpha' : 'fixture-beta'
      const c = runtime.chat.create(owner, undefined, 'direct', {backendId:'fixture', model}).id
      replies = i===1 ? [[read('read-for-comparison','missing.md')], '清单文件未提供。'] : ['请提供要核对的清单。']
      send(c,'核对清单中缺失的文件，并列出待确认项')
      await complete(c)
    }
    const { rows } = runtime.chat.comparisons(owner,{})
    assert(rows[0]?.conditions)
    assert.equal(rows.filter(row=>row.conditions===rows[0]?.conditions).length,6)
    assert.equal(new Set(rows.slice(0,6).flatMap(row=>row.models)).size,2)
  }

  const approval = create()
  replies = [[patch('pending',initial,[[3,'REVIEW-PENDING']])]]
  send(approval,'复核待批准的记录')
  const deadline = Date.now()+20000
  while(!pending(approval).length){
    assert(Date.now()<deadline,'Expected a second conversation with a pending review')
    await delay(40)
  }
  // Another local client can request and approve this fixed edit while the
  // first is writing a review. The ordinary API and SSE path stay unmodified.
  if (values['draft-patches']) replies = [[call('draft-edit', 'file_patch', {
    path: 'notes.md', revision: fileDigest(second),
    edits: [
      { oldText: 'line-8\n', newText: 'heading\nline-8\n' },
      { oldText: 'REVISION-B\n', newText: 'REVISION-D\n' },
    ],
  })]]
  if (values.steering) {
    steeringStep = 0
    replies = ['初稿', '按最新要求整理完毕。', '后续任务已完成。']
  }
  // Resolve only the locally approved pairing, once, after both hosts have finished setup.
  if (target) {
    runtime.chat.update(direct,owner,{title:'核对工作室消息'})
    remoteApproval = () => {
      remoteApproval = undefined
      const peers = runtime.peers.agentTargets(owner)
      assert.equal(peers.length, 1)
      replies.push('请在审批记录中核对远端接收状态。')
      return [call('remote-approval', 'roppo_remote', { action:'send', peerId:peers[0]!.id,
        conversation:target, text:'请确认收到这条远程验收消息。' })]
    }
  }
  writeFileSync(join(root,'fixture.json'),JSON.stringify({url,cookie,direct,run,history,approval,edges,archive,...(values.steering && {gates:root})}),{mode:0o600})
  console.log('Ready',root)
}
try { await seed() } catch(error) {
  await stop()
  throw error
}
