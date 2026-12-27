/** Loopback-only UI fixture. Use a fresh directory and tests/browser/task-calls.py. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configSchema } from '../../src/config.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'
import { stableDigest } from '../../src/sources.ts'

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
    body:JSON.stringify({username:'task-calls',displayName:'调用测试',password:randomUUID(),remember:false})})
  assert.equal(setup.status,201)
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const identity = await (await fetch(url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
  const owner = identity.user.id
  const {chat,store} = runtime
  const create = (name:string) => chat.createNamedRoppo(owner,{name,systemPrompt:''}).id
  const active = create('Main')
  const conversationId = create('Project')
  const first = randomUUID(), next = randomUUID(), other = randomUUID()
  const task = 'plan:' + stableDigest([conversationId,'router',first])
  const now = Date.now()
  for (const id of [first,next,other]) store.put('chat-run',id,{id,conversationId,triggerId:id,createdAt:now,executionMode:'direct'})
  const activityId = randomUUID()
  store.put('chat-plan',task,{id:task,activityId,conversationId,runId:first,title:'Cross-turn audit',
    steps:[{id:'audit',title:'Review both turns',state:'completed'}],createdAt:now,updatedAt:now})
  const decision = randomUUID()
  store.put('chat-message',decision,{id:decision,conversationId,runId:first,role:'assistant',status:'complete',sequence:1,
    text:'Continue?',createdAt:now,decision:{question:'Continue?',options:[{label:'Yes'},{label:'No'}],answer:'Yes',planId:task,replyRunId:next}})
  let at = now
  const add = (runId:string | undefined,label:string,extra:object={}) => {
    const call = {id:randomUUID(),conversationId,runId,triggerId:runId,kind:'tool',name:'direct_read',state:'completed',
      trace:{kind:'read',label},startedAt:at,endedAt:++at,...extra}
    store.put('chat-call',call.id,call)
    return call.id
  }
  add(first,'router',{id:activityId,kind:'router',name:'router'})
  add(first,'internal',{name:'chat_plan_update'})
  add(undefined,'legacy',{parentId:activityId})
  const related = [add(first,'first.md'),add(next,'next.md')]
  const unrelated = [add(first,'outside-task.md',{triggerId:randomUUID()}),add(other,'other-turn.md')]
  // One early failure followed by over two unfiltered pages. The first
  // and last later reads of that file must remain distinguishable.
  const long = create('Long turn')
  const run = randomUUID()
  store.put('chat-run',run,{id:run,conversationId:long,triggerId:run,createdAt:now,executionMode:'direct'})
  const original = store.get<object>('chat-conversation',long)!
  store.put('chat-conversation',long,{...original,sequence:2})
  const user = 'user:'+run
  store.put('chat-message',user,{id:user,conversationId:long,runId:run,role:'user',sequence:1,
    text:'Investigate first failure',createdAt:now,status:'complete'})
  const failed = add(run,'retry.md',{conversationId:long,state:'failed'})
  for (let i=1;i<204;i++) add(run,i===1 ? 'retry.md' : 'other-'+i+'.md',{conversationId:long})
  add(run,'retry.md',{conversationId:long})
  const reply = randomUUID()
  store.put('chat-message',reply,{id:reply,conversationId:long,runId:run,role:'assistant',sequence:2,
    text:'Audit complete',createdAt:at,status:'complete'})
  writeFileSync(join(root,'fixture.json'),JSON.stringify({url,cookie,active,conversationId,task,related,unrelated,long,run,failed}),{mode:0o600})
  console.log('Ready',root)
}
try { await seed() } catch (e) { await stop(); throw e }
