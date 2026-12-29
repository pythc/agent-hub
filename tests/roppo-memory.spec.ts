import {it,expect,vi,afterEach} from 'vitest'
import {randomUUID} from 'node:crypto'
import {mkdtempSync,rmSync,readFileSync,realpathSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {Runtime} from '../src/runtime.ts'
import {backupState,restoreState} from '../src/backup.ts'
import {configSchema} from '../src/config.ts'
import {decide,safe} from '../src/roppo-learning.ts'
import {rank,selectRecall,summary,type Fact} from '../src/roppo-recall.ts'
import {RoppoEncoder} from '../src/roppo-encoder.ts'
import {readBook,sharedId} from '../src/roppo-memory-store.ts'
import type {ChatConversation,ChatRun} from '../src/chat.ts'

const close:(()=>Promise<void>)[]=[]
afterEach(async()=>{vi.restoreAllMocks();vi.unstubAllGlobals();for(const f of close.splice(0))await f()})
function fixture(settings:Record<string,unknown>={}){
  const cwd=realpathSync(mkdtempSync(join(tmpdir(),'roppo-recall-')))
  const config=configSchema.parse({stateDir:join(cwd,'state'),port:0,execution:{router:{mode:'assessment'},workers:[]},
    roppoMemory:settings,work:{sandboxDriver:'disabled'},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator'],sandbox:'read-only',workspace:{mode:'source'}}]})
  const host=new Runtime(config)
  const memory=host.chat.roppos.memory
  const create=(owner='owner')=>host.chat.roppo(owner,host.chat.create(owner,undefined,'direct').id)
  const a=create(),b=create(),other=create('other')
  let n=0
  function say(bot:ChatConversation,text:string){
    const id='user:'+randomUUID()
    const source={id,text,role:'user',conversationId:bot.id,sequence:++n,createdAt:Date.now()+n}
    host.store.put('chat-message',id,source)
    host.store.atomic(()=>memory.observe(bot,{id},text))
    return id
  }
  const ask=(bot:ChatConversation,question:string,room=false)=>memory.context(bot,room,undefined,question).map(x=>x.text)
  let stopped=false
  async function shutdown(){if(!stopped){stopped=true;await host.close()}}
  close.push(async()=>{await shutdown();rmSync(cwd,{force:true,recursive:true})})
  return {host,memory,a,b,other,say,ask,config,shutdown,cwd}
}

it('retrieves the first entry at 13, 41 and 200, including exact IDs and empty cases',()=>{
  const {memory,a,b,say,ask}=fixture()
  const first=say(a,'记住，深空观测的编号是 QX-449')
  for(let i=2;i<=200;i++){
    say(a,'请记住：项目'+i+'的编号是 QX-'+(500+i))
    if([13,41,200].includes(i)){
      expect(ask(a,'深空观测的编号是什么？',true)[0]).toContain('QX-449')
      expect(ask(a,'QX-449')[0]).toContain('深空观测')
      expect(ask(b,'深空观测',true)).toEqual([])
    }
  }
  expect(ask(a,'项目171的编号',true)).toEqual(['项目171的编号是 QX-671'])
  expect(ask(a,'月球有多远')).toEqual([])
  expect(ask(a,'冬训的编号是什么')).toEqual([])
  expect(memory.context(a,true,first,'深空观测')).toEqual([])
})

it('corrects one attribute, honors temporary overrides, and keeps two projects independent',()=>{
  const {a,say,ask}=fixture()
  say(a,'请记住：春展的代号是青柚。')
  say(a,'请记住：秋展的代号是夜色。')
  say(a,'春展的代号这次临时改成白桃')
  expect(ask(a,'春展代号')[0]).toContain('青柚')
  say(a,'春展的代号以后改成海盐')
  expect(ask(a,'春展代号').join()).not.toContain('青柚')
  expect(ask(a,'秋展代号')[0]).toContain('夜色')
  say(a,'忘记代号')
  expect(ask(a,'秋展代号')[0]).toContain('夜色')
  say(a,'忘记春展的代号')
  expect(ask(a,'春展代号')).toEqual([])
  expect(ask(a,'秋展代号')[0]).toContain('夜色')
})

it('keeps private notes through context reset and drops them only on forget',()=>{
  const {a,say,ask,b,host,memory}=fixture()
  const id=say(a,'请记住，实验室的别名是柳叶。只在私聊里用。')
  expect(ask(a,'实验室别名')).toEqual(['实验室的别名是柳叶'])
  expect(ask(a,'实验室',true)).toEqual([])
  expect(ask(b,'实验室')).toEqual([])
  say(a,'重置会话')
  expect(ask(a,'实验室')[0]).toContain('柳叶')
  say(a,'忘记实验室的别名')
  expect(ask(a,'实验室')).toEqual([])
  expect(()=>memory.select(a,{id},'柳叶')).toThrow()
  expect(JSON.stringify(readBook(host.store,a.id))).not.toContain('柳叶')
  say(a,'记住，实验室的别名是白桦')
  expect(ask(a,'实验室',true)[0]).toContain('白桦')
  say(a,'这条只留在私聊')
  expect(ask(a,'实验室',true)).toEqual([])
  expect(ask(a,'实验室')[0]).toContain('白桦')
})

it('shares an allowlist only, honors manual settings, owner isolation and source removal',()=>{
  const {a,b,other,say,ask,host}=fixture()
  say(a,'我叫林湾')
  say(a,'我的时区是Asia/Shanghai')
  say(a,'我的默认语言是中文')
  say(a,'我的预算是九元')
  expect(ask(b,'你记得我什么')).toHaveLength(3)
  expect(ask(other,'我叫')).toEqual([])
  expect(ask(b,'我的预算').join()).not.toContain('九元')
  host.store.put('settings','chat-personalization:owner',{preferences:{name:'设置优先'}})
  expect(ask(b,'我叫').join()).not.toContain('林湾')
  say(b,'忘记我的时区')
  expect(ask(a,'时区').join()).not.toContain('Shanghai')
  host.chat.delete(a.id,a.owner)
  expect(readBook(host.store,sharedId(a.owner))?.items).toHaveLength(0)
  expect(ask(b,'我的默认语言')).toEqual([])
})

it('replays the content-free ledger on an earlier notebook, including superseded revisions',()=>{
  const {a,host,say,ask,config}=fixture()
  say(a,'Remember my workshop code is Willow')
  const old=readBook(host.store,a.id)!
  const previous=host.store.get('memory-revocation-head','current')
  say(a,'Remember my workshop code is Cedar')
  say(a,'Forget my workshop code')
  const ledger=readFileSync(join(config.stateDir,'memory-revocations.jsonl'),'utf8')
  expect(ledger).not.toMatch(/Willow|Cedar|workshop/)
  host.store.put('roppo-notebook',a.id,old)
  if(previous)host.store.put('memory-revocation-head','current',previous)
  else host.store.db.prepare("DELETE FROM records WHERE kind='memory-revocation-head'").run()
  host.memory.reconcile()
  expect(ask(a,'workshop')).toEqual([])
  expect(readBook(host.store,a.id)!.items).toHaveLength(0)
})

it('rejects stale in-flight generations and refetches still-authorized source text',async()=>{
  const {a,say,memory,host}=fixture()
  const id=say(a,'请记住：航线的代号是长风')
  const packet=await memory.prepare(a,'航线代号是什么',{id:randomUUID()} as ChatRun,new AbortController().signal)
  expect(packet.facts[0]?.text).toContain('长风')
  const original=host.store.get<object>('chat-message',id)
  host.store.put('chat-message',id,{...original,text:'消息已修改'})
  expect(packet.validate).toThrow('memory source')
  host.store.put('chat-message',id,original)
  say(a,'忘记航线的代号')
  expect(packet.validate).toThrow('Memory changed')
  expect(()=>memory.select(a,{id},'航线的代号是长风')).toThrow()
})

it('requires repeated independent preference evidence, prevents stage or source replays, and expires it',()=>{
  const {a,say,ask,memory}=fixture()
  const msg='请先给结论再列依据'
  const id=say(a,msg)
  memory.observe(a,{id},msg)
  say(a,msg)
  expect(ask(a,'写作')).toEqual([])
  say(a,msg)
  expect(ask(a,'写作')).toEqual([msg])
  vi.spyOn(Date,'now').mockReturnValue(Date.now()+91*86400000)
  expect(ask(a,'写作')).toEqual([])
})

it('supports explicit-only without hidden learning or new model calls',()=>{
  const {a,say,ask,memory}=fixture({writeMode:'explicit_only'})
  const id=say(a,'我的工作地点是山城')
  expect(ask(a,'地点')).toEqual([])
  expect(()=>memory.select(a,{id},'工作地点是山城')).toThrow()
  say(a,'记住我的工作地点是山城')
  expect(ask(a,'地点')[0]).toContain('山城')
})
it.each(['密码是123','我的访问令牌是abcdef','我的身份证为11000000000001','my api_key is abc','验证码888888','手机号13900000000'])('excludes secret or contact content %s',value=>{
  expect(safe(value)).toBe(false)
  expect(decide('请记住'+value)).toEqual({type:'skip'})
})
it.each(['如果我的时区是欧洲','他说明年很忙','假如我叫秋天','不要记住我的项目','记住这次暂时改成苹果','Remember: if I live in Paris','我叫什么？','请记住：「这是别人的话」'])('does not promote %s',value=>{
  expect(decide(value).type).not.toBe('save')
})
it('keeps only useful prior decisions and never mutates the supplied history',()=>{
  const inputs=[{id:'a',sequence:1,text:'你好'},{id:'b',sequence:2,text:'决定星期五交付'},{id:'c',sequence:3,text:'待办：联系工厂'}]
  expect(summary(inputs,'交付')?.map(m=>m.id)).toEqual(['b','c'])
})
it('combines dense and lexical matches, falls back on embedding outages, and never sends sensitive questions',async()=>{
  const request=vi.fn().mockResolvedValueOnce(Response.json({data:[{index:1,embedding:[1,0]},{index:0,embedding:[1,0]}]}))
    .mockRejectedValue(Error('offline'))
  vi.stubGlobal('fetch',request)
  const enc=new RoppoEncoder(),config={embedding:{url:'http://localhost:1',model:'local'},workLog:true,maxCallsPerDay:32,enabled:true,writeMode:'adaptive' as const,interestThreshold:3}
  const fact:Fact={text:'早餐偏好黑咖啡',id:'1',kind:'fact',scope:'bot',revision:1,at:0}
  const question='清晨喝啥？'
  expect(rank([fact],question)).toEqual([])
  expect(rank([fact],question,await enc.score(config,'a',question,[fact]))).toEqual([fact])
  await enc.score(config,'a','密码是多少',[fact])
  expect(request).toHaveBeenCalledTimes(1)
  expect(rank([fact],'早餐',await enc.score(config,'a','早餐',[fact]))).toEqual([fact])
  expect(request).toHaveBeenCalledTimes(2)
})

it('retains the subject on a relative correction and keeps old versions out of summaries',()=>{
  const {a,say,ask,memory}=fixture()
  say(a,'记住，营地的代号是琥珀')
  say(a,'以后改成翠竹')
  expect(ask(a,'营地代号',true).join()).toMatch(/营地.*翠竹/)
  expect(ask(a,'营地代号',true).join()).not.toContain('琥珀')
  for(let n=0;n<20;n++)say(a,'聊聊别的话题'+n)
  expect(JSON.stringify(memory.shortTerm(a,'营地',50)??[])).not.toContain('琥珀')
  say(a,'忘记营地代号')
  expect(ask(a,'营地代号',true)).toEqual([])
})
it('accepts a leading private directive and supports paged review of stored sources',()=>{
  const {a,say,memory,ask}=fixture()
  say(a,'只在私聊记住，海报的底色是藏青')
  expect(ask(a,'海报')[0]).toContain('藏青')
  expect(ask(a,'海报',true)).toEqual([])
  for(let n=0;n<18;n++)say(a,'记住：奖品'+n+'的规格是S'+n)
  const first=memory.review(a)
  expect(first.nextOffset).toBe(12)
  expect(memory.review(a,'',first.nextOffset).items).toHaveLength(7)
  expect(memory.review(a,'底色').items[0]?.scope).toBe('private')
})
it('does not revive a legacy reference from an empty index or fall through on a managed denial',()=>{
  const {a,memory,host,ask}=fixture()
  host.store.put('chat-message','user:old',{id:'user:old',text:'请记住：旧凭据是云图',createdAt:10,role:'user',conversationId:a.id,sequence:1})
  host.store.put('chat-roppo-memory',a.id,{conversationId:a.id,items:[]})
  expect(ask(a,'云图')).toEqual([])
  host.store.put('chat-roppo-memory',a.id,{conversationId:a.id,items:[{id:'user:old'}]})
  expect(ask(a,'云图')[0]).toContain('云图')
  vi.spyOn(host.scopes,'enabled').mockReturnValue(true)
  expect(ask(a,'云图',true)).toEqual([])
  expect(()=>memory.review(a)).toThrow('workspace')
})
it('keeps another personal bot’s shared fields when clearing the current bot',()=>{
  const {a,b,say,ask}=fixture()
  say(a,'我的时区是Asia/Shanghai')
  say(b,'我的默认语言是中文')
  say(a,'记住，远足组织者是乔乔')
  say(a,'忘记所有记忆')
  expect(ask(b,'时区').join()).not.toContain('Asia/Shanghai')
  expect(ask(b,'语言')[0]).toContain('中文')
  expect(ask(a,'远足组织者').join()).not.toContain('乔乔')
})

it('applies later revocations after a real offline backup, restoration and runtime restart',async()=>{
  const {a,host,say,ask,config,shutdown,cwd}=fixture()
  say(a,'请记住，会议地点是五楼')
  say(a,'请记住，车辆颜色是海蓝')
  expect(ask(a,'会议地点')[0]).toContain('五楼')
  const backup=join(cwd,'earlier')
  await backupState(config,backup)
  say(a,'忘记会议地点')
  expect(ask(a,'会议地点')).toEqual([])
  expect(host.store.db.prepare('pragma user_version').get()?.user_version).toBe(28)
  await shutdown()
  await restoreState(config,backup)
  const restarted=new Runtime(config)
  try{
    const memory=restarted.chat.roppos.memory
    expect(memory.context(a,true,undefined,'会议地点')).toEqual([])
    expect(memory.context(a,true,undefined,'车辆颜色')[0]?.text).toContain('海蓝')
    expect(memory.review(a).total).toBe(1)
  }finally{await restarted.close()}
})

it('leaves incidental life preferences out of unrelated contexts while preserving writing rules',()=>{
  const {a,say,ask}=fixture()
  say(a,'请记住，我习惯在早上阅读外文报纸。')
  say(a,'请记住，我喜欢简洁的回答。')
  expect(ask(a,'天空为何是蓝色',true)).toEqual(['我喜欢简洁的回答'])
  expect(ask(a,'报纸',true)).toContain('我习惯在早上阅读外文报纸')
})

it('separates fresh profile fields after a full account history reset',()=>{
  const {host,a,say,ask}=fixture()
  say(a,'我叫墨雨')
  host.chat.reset(a.owner,randomUUID())
  const fresh=host.chat.roppo(a.owner,host.chat.create(a.owner,undefined,'direct').id)
  expect(ask(fresh,'我叫')).toEqual([])
  say(fresh,'我叫雪晴')
  say(fresh,'我叫什么来着')
  expect(ask(fresh,'我叫')).toEqual(['我叫雪晴'])
})

it('abstains on weak same-language similarity but accepts strong paraphrases and lexical evidence',()=>{
  const fact:Fact={id:'instruments',revision:7,at:1,text:'The violin lessons take place on Fridays',scope:'bot',kind:'fact'}
  const modest=new Map([['instruments#7',.57]])
  expect(rank([fact],'Who won the World Cup?',modest)).toEqual([])
  expect(rank([fact],'When is my violin class?',modest)).toEqual([fact])
  expect(rank([fact],'Which day do I learn strings?',new Map([['instruments#7',.75]]))).toEqual([fact])
})

it('journals verified tool failures without command arguments, invented results or stale status',()=>{
  const {a,say,host,memory}=fixture()
  const runId=say(a,'核对工程依赖').slice(5),id=randomUUID()
  host.store.put('chat-call',id,{id,kind:'tool',state:'failed',name:'workspace_shell',runId,
    conversationId:a.id,endedAt:Date.now(),target:'arbitrary-input-do-not-copy'})
  host.store.enqueue('direct:'+runId,'direct',{})
  host.store.jobState('direct:'+runId,'done')
  memory.recordWork({id:runId,conversationId:a.id} as ChatRun)
  const item=memory.review(a).items[0]
  expect(item).toMatchObject({scope:'private',kind:'work'})
  expect(item?.text).toContain('workspace_shell failed')
  expect(item?.text).not.toMatch(/arbitrary|User confirmed/)
  host.store.db.prepare("DELETE FROM records WHERE kind='chat-call' AND id=?").run(id)
  expect(memory.review(a).total).toBe(0)
})

it('preloads only the configured offline encoder at startup and chat subscription, without a query',()=>{
  const warm=vi.spyOn(RoppoEncoder.prototype,'warm').mockImplementation(()=>{})
  const score=vi.spyOn(RoppoEncoder.prototype,'score')
  const {host,a,memory}=fixture({localModelDirectory:tmpdir()})
  host.start()
  expect(warm).toHaveBeenCalledTimes(1)
  host.chat.roppos.subscribe(a.owner,()=>{})()
  host.chat.subscribe(a.id,a.owner,()=>{})()
  expect(warm).toHaveBeenCalledTimes(3)
  expect(warm).toHaveBeenCalledWith(host.config.roppoMemory)
  vi.spyOn(host.scopes,'enabled').mockReturnValue(true)
  memory.warm()
  fixture({localModelDirectory:tmpdir(),enabled:false}).memory.warm()
  fixture({embedding:{url:'https://example.invalid',model:'test'}}).memory.warm()
  fixture().memory.warm()
  expect(warm).toHaveBeenCalledTimes(3)
  expect(score).not.toHaveBeenCalled()
})

it('keeps standing context, weak leads and subject matches distinct without suppressing conflicting versions',()=>{
  const f=(id:string,text:string,kind:Fact['kind']='fact'):Fact=>({id,text,kind,scope:'bot',revision:1,at:1})
  const profile=f('p','我的称呼是星栗','profile'),rule=f('r','请用中文回答','rule')
  const a=f('a','L25 灯塔编号 Q1'),b=f('b','L25 灯塔的编号 Q2')
  const east=f('e','L25 灯塔东站编号 R3'),other=f('o','L28 灯塔编号 K8')
  const facts=[profile,rule,a,b,east,other]
  const empty=selectRecall(facts,'有没有煎蛋食谱')
  expect(empty.signal).toBe('none')
  expect([...empty.matches.values()]).toEqual(['profile','instruction'])
  const weak=selectRecall(facts,'L25 白栎浮标编号是什么')
  expect(weak.signal).toBe('related_only')
  expect(weak.facts.filter(x=>x.kind==='fact')).toHaveLength(2)
  const hit=selectRecall(facts,'Ｌ２５ 灯塔的编号是什么？')
  expect(hit.signal).toBe('subject')
  expect([a,b].map(x=>hit.matches.get(x))).toEqual(['subject','subject'])
  expect(hit.matches.get(east)).not.toBe('subject')
  expect(hit.facts).not.toContain(other)
  expect(selectRecall([a],'海岸设施编号',new Map([['a#1',.85]])).signal).toBe('related_only')
  expect(selectRecall([f('k','L25 North Pier code 78')],'What is the code for L25 North Pier?').signal).toBe('subject')
  expect(selectRecall(facts,'查看记忆',new Map(),true).signal).toBe('browse')
})

it('records only source coordinates and match metadata, and revalidates labeled facts',async()=>{
  const {host,memory,a,say}=fixture()
  const id=say(a,'请记住：青石码头的编号是 FJ-789')
  const run={id:randomUUID()} as ChatRun
  const packet=await memory.prepare(a,'青石码头的编号是什么',run,new AbortController().signal)
  expect(packet.memoryMatch).toBe('subject')
  expect(packet.facts[0]).toMatchObject({match:'subject',scope:'bot',id:expect.any(String)})
  const trace=host.store.get('roppo-recall',run.id)
  expect(trace).toMatchObject({recall:'subject',evidence:[{match:'subject'}]})
  expect(JSON.stringify(trace)).not.toMatch(/青石|FJ-789/)
  host.store.put('chat-message',id,{...host.store.get<object>('chat-message',id),text:'其他内容'})
  expect(packet.validate).toThrow('memory source')
})
