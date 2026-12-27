/** Isolated loopback shell and synthetic browser receipts. Run via tests/browser/job-evidence.py. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { configSchema } from '../../src/config.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'
import type { WorkItem } from '../../src/work.ts'

const path = process.argv[2]
assert(path, 'Expected a fresh private directory')
mkdirSync(path, {mode:0o700})
const root = realpathSync(path), cwd = join(root,'project')
mkdirSync(cwd)
const config = configSchema.parse({
  stateDir:join(root,'state'),port:0,work:{sandboxDriver:'disabled',network:true},
  execution:{router:{mode:'assessment'},workers:[]},
  sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'workspace-write',workspace:{mode:'source'}}],
})
let jobId = ''
const runtime = new Runtime(config,{model:{async run(request) {
  const threadId = request.threadId ?? randomUUID()
  request.onThread?.(threadId)
  assert(!jobId)
  const command = 'while [ ! -f release ]; do sleep .05; done; printf "%34000s\\n" done; exit 7'
  const result = await request.onTool!('workspace_shell',{command,background:true},randomUUID())
  assert(result.success)
  jobId = JSON.parse(result.contentItems[0]!.text!).id
  return {threadId,turnId:randomUUID(),text:'Command submitted'}
}}})
const server = await serve(runtime,{clientHome:join(root,'client-home')})
async function stop() { server.server.closeAllConnections(); await server.shutdown() }
process.once('SIGINT',stop)
process.once('SIGTERM',stop)

async function seed() {
  const {url} = server
  const authorization = 'Bearer ' + readFileSync(server.tokenPath,'utf8').trim()
  const setup = await fetch(url+'/account/setup',{method:'POST',headers:{authorization,origin:url,'content-type':'application/json'},
    body:JSON.stringify({username:'job-evidence',displayName:'Review',password:randomUUID(),remember:false})})
  assert.equal(setup.status,201)
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const identity = await (await fetch(url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
  const owner = identity.user.id
  const {chat,store} = runtime
  chat.setApprovalMode(owner,'full')
  const conversationId = chat.create(owner,{cwd,sourceId:'local'},'direct').id
  const {runId} = chat.send(conversationId,owner,{text:'Check the build',clientMessageId:randomUUID()})
  const started = Date.now()
  while (store.db.prepare('SELECT state FROM jobs WHERE id=?').get('direct:'+runId)?.state !== 'done') {
    assert(Date.now()-started < 15000,'The simulated turn did not finish')
    await delay(25)
  }
  const job = store.get<WorkItem>('work',jobId)!
  assert(job.state === 'running' && realpathSync(job.cwd).startsWith(root+sep))
  const release = join(job.cwd,'release')
  const shell = chat.view(conversationId,owner).calls.find(c => c.receipt?.kind === 'shell' && c.receipt.jobId === job.id)!
  function add(name:string,extra:object) {
    const id = randomUUID()
    store.put('chat-call',id,{id,conversationId,runId,triggerId:runId,kind:'tool',name,state:'completed',
      startedAt:shell.startedAt,endedAt:shell.endedAt,...extra})
  }
  const origin = 'https://docs.example'
  add('web_search',{trace:{kind:'website',webActivity:{kind:'search',queryCount:2,sources:[{host:'docs.example',url:origin}]}}})
  const capture = randomUUID()
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQ0AAAAASUVORK5CYII=','base64')
  const screenshot = join(root,'capture.png')
  writeFileSync(screenshot,bytes,{mode:0o400})
  store.put('asset',capture,{id:capture,kind:'browser-screenshot',conversationId,runId,ticketId:'direct:'+runId,
    path:screenshot,name:'capture.png',bytes:bytes.length,mime:'image/png',explicitChat:true,url:origin+'/private',title:'private'})
  add('workspace_browser',{action:'screenshot',analysisImageIds:[capture]})
  const item = {target:'0123456789abcdef',queuedAt:shell.startedAt,startedAt:shell.startedAt,endedAt:shell.endedAt}
  add('opencode/webfetch_batch',{webBatch:{callId:'private-provider-id',items:[
    {...item,status:'completed',reused:true},{...item,status:'failed',failure:'http',httpStatus:503},
  ]}})
  writeFileSync(join(root,'fixture.json'),JSON.stringify({url,cookie,conversationId,jobId,callId:shell.id,release}),{mode:0o600})
}
try { await seed() } catch (error) { await stop(); throw error }
