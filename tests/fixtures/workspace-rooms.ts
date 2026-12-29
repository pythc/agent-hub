/** Loopback-only UI fixture. Use a fresh directory and tests/browser/workspace-rooms.py. */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { configSchema } from '../../src/config.ts'
import { Runtime } from '../../src/runtime.ts'
import { serve } from '../../src/server.ts'
import type { ChatConversation } from '../../src/chat.ts'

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
    body:JSON.stringify({username:'room-review',displayName:'群聊验证',password:randomUUID(),remember:false})})
  assert.equal(setup.status,201)
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]!
  const identity = await (await fetch(url+'/api/chat/readiness',{headers:{cookie}})).json() as {user:{id:string}}
  const owner = identity.user.id
  const {chat,store} = runtime
  const create = (name:string) => chat.createNamedRoppo(owner,{name,systemPrompt:''}).id
  const ada = create('Ada'), li = create('小李'), bo = create('小博')
  const members = [ada,li]
  const room = (name:string) => chat.roppos.create(owner,{name,members,clientMessageId:randomUUID()}).id
  const group = room('研究群'), second = room('交付群'), dm = randomUUID()
  store.put('chat-roppo-room',dm,{id:dm,owner,kind:'private',members,threads:{},sequence:0,updatedAt:Date.now()})
  const add = (roomId:string,text:string) => {
    const room = store.get<{sequence:number}>('chat-roppo-room',roomId)!
    const sequence = room.sequence+1, id = randomUUID()
    store.put('chat-roppo-room',roomId,{...room,sequence})
    store.put('chat-roppo-message',id,{roomId,id,sequence,sender:{id:li,name:'小李'},mentions:[],receivedBy:[ada],
      runs:[],createdAt:Date.now(),text})
    return id
  }
  add(dm,'私信详情')
  const old = add(group,'很早的引用')
  for (let i=1;i<=53;i++) add(group,'上一页的记录 '+i)
  const quote = add(group,'请确认分工')
  add(second,'请核对记录')

  // Seed a pending planning card without contacting a provider.
  const runId = randomUUID(), id = 'planning:'+runId, planId = randomUUID()
  const conversation = store.get<ChatConversation>('chat-conversation',ada)!
  store.put('chat-conversation',ada,{...conversation,sequence:1})
  store.put('chat-planning',ada,{id:planId,conversationId:ada,state:'question',turns:[runId],answered:0,messageId:id})
  store.put('chat-run',runId,{id:runId,conversationId:ada,triggerId:runId,planningId:planId,createdAt:Date.now()})
  store.put('chat-message',id,{id,runId,conversationId:ada,role:'assistant',text:'选择准备方式',sequence:1,
    createdAt:Date.now(),status:'complete',planningOnly:true,
    decision:{planId,question:'选择准备方式',options:[{label:'按计划执行'},{label:'先复核'},{label:'暂缓'}]}})
  writeFileSync(join(root,'fixture.json'),JSON.stringify({url,cookie,ada,li,bo,group,second,dm,quote,old}),{mode:0o600})
  console.log('Ready',root)
}
try { await seed() } catch (e) { await stop(); throw e }
