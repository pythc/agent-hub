import { randomUUID } from 'node:crypto'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { roppoUserPost } from '../src/chat-roppos.ts'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { RoomDrafts, checkDraft, matchesQuote } from '../web/workspace-ui/src/live/room-drafts.ts'

const room = { id:'a', kind:'group' as const, memberRevision:'before', members:[{ id:'li', unavailable:false }] }
const other = { ...room, id:'b' }

it('keeps only group drafts, with a fresh quote required for the exact sender and message', () => {
  const drafts = new RoomDrafts()
  const message = { id:'m', sequence:22, createdAt:24, text:'not retained', sender:{id:'li'} }
  drafts.edit(room,{text:'one',picked:['li'],privateReply:true,files:['file']})
  const observed = new Set(drafts.ids())
  drafts.edit(other,{text:'two'})
  drafts.retain(new Set(['a']), observed)
  expect(drafts.read('b').text).toBe('two')
  drafts.edit({...room,kind:'private',id:'dm'},{text:'no'})
  expect(drafts.read('dm').text).toBe('')
  drafts.reply(room,{...message,card:{kind:'form'}})
  expect(drafts.read('a').quote).toBeUndefined()
  drafts.reply(room,message)
  const draft = drafts.read('a')
  expect(draft).toMatchObject({text:'one',picked:[],privateReply:true,files:['file']})
  expect(JSON.stringify(draft)).not.toContain(message.text)
  expect(matchesQuote(draft.quote!,message)).toBe(true)
  for(const patch of [{id:'x'},{sender:{id:'x'}},{sequence:23},{createdAt:2},{card:{}}, {sender:undefined}])
    expect(matchesQuote(draft.quote!,{...message,...patch})).toBe(false)
  expect(checkDraft({...room,members:[]},draft,[{id:'file'}])).toMatchObject({invalidSender:true,changedFiles:false})
  expect(checkDraft(room,draft,[{id:'new'}]).changedFiles).toBe(true)
  drafts.retain(new Set(['b']))
  expect(drafts.read('a')).toMatchObject({text:'',privateReply:false,files:[]})
  expect(drafts.read('a').quote).toBeUndefined()
  expect(drafts.read('b').text).toBe('two')
})

it('never silently adopts a new audience or switches private replies to group replies', () => {
  const drafts = new RoomDrafts()
  drafts.edit(room,{text:'draft',picked:['li'],privateReply:true})
  const changed = {...room,memberRevision:'after',members:[{id:'li',unavailable:true}]}
  drafts.edit(changed,{text:'still editing'})
  expect(checkDraft(changed,drafts.read('a'))).toMatchObject({stale:true,invalidRecipient:true})
  drafts.edit(changed,{picked:[]})
  expect(drafts.read('a').privateReply).toBe(true)
  expect(checkDraft(changed,drafts.read('a'))).toMatchObject({stale:true,privateTarget:false})
  drafts.edit(changed,{memberRevision:'after'})
  expect(checkDraft(changed,drafts.read('a')).stale).toBe(false)
})

it('allows one submission per room, survives a remount and ignores late results after cleanup', async () => {
  const drafts = new RoomDrafts()
  drafts.edit(room,{text:'send this'})
  const original = drafts.read('a')
  let resolve!: (value: 'sent') => void
  const gate = new Promise<'sent'>(done => { resolve = done })
  let sends = 0
  const send = () => { sends++; return gate }
  const pending = drafts.run(room,original,send)
  expect(drafts.read('a').pending).toBe(true)
  await drafts.run(room,original,send)
  await drafts.run(room,drafts.read('a'),send)
  drafts.edit(room,{text:'late'})
  drafts.edit(other,{text:'unrelated'})
  expect(drafts.read('a').text).toBe('send this')
  expect(sends).toBe(1)
  resolve('sent')
  await pending
  expect(drafts.read('a').text).toBe('')
  expect(drafts.read('b').text).toBe('unrelated')
  const upload = drafts.run(other,drafts.read('b'),async()=>({files:['upload']}))
  drafts.retain(new Set())
  drafts.edit(other,{text:'new'})
  await upload
  expect(drafts.read('b')).toMatchObject({text:'new',files:[],pending:false})
  await expect(drafts.run(other,drafts.read('b'),async()=>{throw Error('network')})).rejects.toThrow('network')
  expect(drafts.read('b')).toMatchObject({text:'new',files:[],pending:false})
})

it('checks group visibility atomically at send time, preserving receipts and older clients', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(),'roppo-room-post-')))
  const config = configSchema.parse({stateDir:join(root,'state'),port:0,execution:{router:{mode:'assessment'},workers:[]},
    work:{sandboxDriver:'disabled',network:false},sources:[{id:'local',kind:'local',cwd:root,allowedActors:['operator']}]})
  const host = new Runtime(config,{model:{async run(){throw Error('No provider calls expected')}}})
  try {
    const owner = 'owner', rooms = host.chat.roppos
    const [a,b,c] = ['Ada','Bo','Chen'].map(name => host.chat.createNamedRoppo(owner,{name,systemPrompt:''}).id) as [string,string,string]
    const id = rooms.create(owner,{clientMessageId:randomUUID(),name:'Lab',members:[a,b]}).id
    const snapshot = () => rooms.view(owner,id)
    const memberRevision = snapshot().room.memberRevision
    expect(memberRevision).toMatch(/^[a-f0-9]{64}$/)
    const payload = roppoUserPost.parse({text:'first',mentions:[a],privateReply:true,clientMessageId:randomUUID(),memberRevision})
    expect(()=>rooms.post('another owner',id,payload)).toThrow('not found')
    const receipt = rooms.post(owner,id,payload)
    rooms.updateMembers(owner,id,{previous:[a,b],members:[a,b,c]})
    expect(snapshot().room.memberRevision).not.toBe(memberRevision)
    expect(rooms.post(owner,id,payload)).toEqual(receipt)
    for(const targets of [{},{mentions:[a],privateReply:true as const},{everyone:true}])
      expect(()=>rooms.post(owner,id,{text:'stale',clientMessageId:randomUUID(),memberRevision,...targets})).toThrow('群成员已变化')
    expect(snapshot().messages.map(m=>m.text)).toEqual(['first'])
    expect(rooms.post(owner,id,{clientMessageId:randomUUID(),text:'legacy',mentions:[c]}).recipients).toEqual([c])
  } finally {
    await host.close()
    rmSync(root,{recursive:true,force:true})
  }
})
