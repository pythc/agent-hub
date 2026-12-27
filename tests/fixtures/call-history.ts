/** Loopback-only UI fixture. Use a fresh directory and tests/browser/call-history.py. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configSchema } from '../../src/config.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'

const path = process.argv[2]
assert(path, 'Expected a fresh private directory')
mkdirSync(path, {mode:0o700})
const root = realpathSync(path)
const config = configSchema.parse({
  stateDir:join(root,'state'),port:0,work:{sandboxDriver:'disabled'},
  execution:{router:{mode:'host'},management:{enabled:true},workers:[]},
  sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}],
})
const runtime = new Runtime(config,{ model:{async run(){
  return {threadId:randomUUID(),turnId:randomUUID(),text:'[[SILENT]]'}
}} })
const host = await serve(runtime,{clientHome:join(root,'client-home')})
async function stop() { host.server.closeAllConnections(); await host.shutdown() }
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
async function seed() {
  const {url} = host
  const authorization = 'Bearer '+readFileSync(host.tokenPath,'utf8').trim()
  const setup = await fetch(url+'/account/setup',{method:'POST',headers:{authorization,origin:url,'content-type':'application/json'},
    body:JSON.stringify({username:'chronology',displayName:'调用测试',password:randomUUID(),remember:false})})
  assert.equal(setup.status,201)
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const identity = await (await fetch(url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
  const owner = identity.user.id
  const {chat,store} = runtime
  const conversationId = chat.createNamedRoppo(owner,{name:'History',systemPrompt:''}).id
  const run = randomUUID()
  const start = Date.parse('2025-11-02T05:30:00Z') // first 01:30 in New York on the fall-back day
  store.put('chat-run',run,{id:run,conversationId,triggerId:run,createdAt:start,executionMode:'direct'})
  const original = store.get<object>('chat-conversation',conversationId)!
  store.put('chat-conversation',conversationId,{...original,sequence:2})
  function add(i:number,extra:object) {
    const id = randomUUID(), startedAt = start + i*60_000
    // Adjacent reads overlap by one second, creating one explicit group
    // that crosses the 100-ID transport limit twice.
    store.put('chat-call',id,{id,conversationId,runId:run,triggerId:run,kind:'tool',name:'direct_read',
      state:'completed',trace:{kind:'read',label:'file-'+i+'.md'},startedAt,endedAt:startedAt+(i===204 ? 14 : 61_000),...extra})
    return id
  }
  const ids = store.atomic(()=>Array.from({length:205},(_,i)=>add(i,
    i===0 ? {workerId:'archive-editor',name:'direct_edit',trace:{kind:'resource',label:'初稿.md'},
      target:'not-a-visible-target',state:'failed'} :
    i===60 ? {workerId:'inspector',trace:{kind:'read',label:'初稿.md'}} : {})))
  add(100,{name:'chat_status_update',workerId:'internal-actor'})
  const user = 'user:'+run, reply = randomUUID()
  store.put('chat-message',user,{id:user,conversationId,runId:run,role:'user',sequence:1,
    text:'Review archive',createdAt:start,status:'complete'})
  store.put('chat-message',reply,{id:reply,conversationId,runId:run,role:'assistant',sequence:2,
    text:'Archive ready',createdAt:start+205*60_000,status:'complete'})
  writeFileSync(join(root,'fixture.json'),JSON.stringify({url,cookie,conversationId,run,ids}),{mode:0o600})
  console.log('Ready',root)
}
try { await seed() } catch (e) { await stop(); throw e }
