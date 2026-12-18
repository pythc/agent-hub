import {expect,it,vi} from 'vitest'
import {compileFunction,constants} from 'node:vm'
import {egoSpaceScript} from '../src/ego-space-script.ts'
import type {EgoObservation} from '../src/ego-snapshot-script.ts'

const run = compileFunction('return (async()=>{\n'+egoSpaceScript+'\n})()',
  ['request','listTaskSpaces','taskSpace','takeOverTaskSpace','console'],
  {importModuleDynamically:constants.USE_MAIN_CONTEXT_DEFAULT_LOADER})

function fixture() {
  const state = {updates:0, ref:1, textbox:11, button:12, focus:11, loader:'old', identity:true}
  const page = {
    targetId:'tab',
    url:()=> 'http://127.0.0.1:4393/chat',
    snapshot:async()=>[
      'root',
      '  text "Token '+state.updates+'"',
      '  textbox [ref='+state.ref+', loc=css:#composer]',
      '  button "Apply" [ref='+(state.ref+1)+', loc=role:button[name="Apply"]]',
    ].join('\n'),
    cdp:vi.fn(async (method: string, params?: {returnByValue?:boolean; functionDeclaration?:string})=>{
      switch(method) {
        case 'Page.getFrameTree': return {frameTree:{frame:{id:'frame',loaderId:state.loader}}}
        case 'Page.createIsolatedWorld':
          if (!state.identity) throw Error('CDP world unavailable')
          return {executionContextId:7}
        case 'Runtime.evaluate': return {result:params?.returnByValue
          ? {value:{focus:state.focus, controls:[state.textbox]}} : {objectId:'textbox'}}
        case 'Accessibility.getFullAXTree':
          return {nodes:[{role:{value:'button'},name:{value:'Apply'},backendDOMNodeId:state.button}]}
        case 'DOM.resolveNode': return {object:{objectId:'button'}}
        case 'Runtime.callFunctionOn': return {result:{value:true}}
        case 'Runtime.releaseObject': return {}
        default: throw Error('Unexpected method '+method)
      }
    }),
    click:vi.fn(async()=>{}),
    fill:vi.fn(async()=>{}),
    keyboard:{press:vi.fn(async()=>{})},
  }
  const taskSpace=async()=>({tabs:async()=>[{label:'p1',active:true,page}]})
  const listTaskSpaces=async()=>[{name:'test',id:1,ownership:'agent'}]
  async function invoke(operation: string, args:string[]=[], expected?:EgoObservation) {
    let response!: {ok:boolean;code?:string;value?:{snapshot:string;check:EgoObservation}}
    await run({operation,args,expected,name:'test',id:1,taskScope:true},listTaskSpaces,taskSpace,taskSpace,{
      log:(line:string)=>{ response=JSON.parse(line.slice('ROPPO_EGO '.length)) },
    })
    return response
  }
  return {state,page,invoke}
}

it('pins the same editable control and button when unrelated markup changes their refs',async()=>{
  const {state,page,invoke}=fixture()
  const first=(await invoke('snapshot')).value!
  state.updates++
  state.ref=7
  expect(await invoke('fill',['@e1','draft'],first.check)).toMatchObject({ok:true})
  expect(await invoke('click',['@e2'],first.check)).toMatchObject({ok:true})
  expect(await invoke('press',['End'],first.check)).toMatchObject({ok:true})
  expect(page.cdp).toHaveBeenCalledWith('DOM.resolveNode',{backendNodeId:12,executionContextId:7})
  expect(page.fill).toHaveBeenCalledWith(expect.stringMatching(/^loc=css:\[data-roppo-/),'draft')
  expect(page.click).toHaveBeenCalledWith(expect.stringMatching(/^loc=css:\[data-roppo-/))
  expect(page.cdp).toHaveBeenCalledWith('Runtime.callFunctionOn',expect.objectContaining({
    objectId:'button',functionDeclaration:expect.stringContaining('removeAttribute'),
  }))
})

it('rejects a replacement control, a different focus, and a reloaded document',async()=>{
  const {state,page,invoke}=fixture()
  const {check}=(await invoke('snapshot')).value!
  const stale={ok:false,code:'browser_stale_snapshot'}
  state.button=123
  state.textbox=124
  state.focus=124
  expect(await invoke('click',['@e2'],check)).toEqual(stale)
  expect(await invoke('fill',['@e1','draft'],check)).toEqual(stale)
  expect(await invoke('press',['Enter'],check)).toEqual(stale)
  state.button=12
  state.loader='new'
  expect(await invoke('click',['@e2'],check)).toEqual(stale)
  expect(page.click).not.toHaveBeenCalled()
  expect(page.fill).not.toHaveBeenCalled()
  expect(page.keyboard.press).not.toHaveBeenCalled()
})

it('requires an unchanged snapshot when a control has no identity witness',async()=>{
  const {state,page,invoke}=fixture()
  state.identity=false
  const {check}=(await invoke('snapshot')).value!
  expect(await invoke('click',['@e2'],check)).toMatchObject({ok:true})
  expect(page.click).toHaveBeenCalledWith('@2')
  state.updates++
  expect(await invoke('click',['@e2'],check)).toEqual({ok:false,code:'browser_stale_snapshot'})
  expect(page.click).toHaveBeenCalledTimes(1)
})
