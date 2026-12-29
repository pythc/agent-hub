import {connectionFetch,childEnvironment} from './network/context.ts'
import {discoverMcpToolNames} from '#roppo-harness'
import {maxWireBytes} from './execution-limits.ts'
import {randomUUID} from 'node:crypto'
import {z} from 'zod'
import {directConnectionEnabled,toolConnectionsSchema,type ToolConnection} from './connector-config.ts'
import type {Runtime} from './runtime.ts'
import {SettingsError} from './settings.ts'

const id=z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/)
const hosts=['localhost','127.0.0.1','[::1]']
const url=z.string().max(2048).url().refine(value=>{
 const address=new URL(value)
 return !address.username&&!address.password&&!address.search&&!address.hash&&
  (address.protocol==='https:'||address.protocol==='http:'&&hosts.includes(address.hostname))
},'Use an HTTPS or loopback HTTP endpoint without URL credentials')
const tools=z.array(z.string().trim().min(1).max(200)).max(150)
const policy=z.object({
 revision:z.number().int().nonnegative(),
 label:z.string().trim().min(1).max(100),
 enabled:z.boolean(),
 direct:z.boolean(),
 availableTools:tools.optional(),
 allowedTools:tools.min(1),
 readOnlyTools:tools,
 assistantReadTools:tools,
}).strict()
const edit=policy.extend({id:id.optional(),webSearch:z.literal(true).optional(),transport:z.discriminatedUnion('kind',[
 z.object({kind:z.literal('stdio'),command:z.string().trim().min(1).max(4000),args:z.array(z.string().max(4000)).max(100)}).strict(),
 z.object({kind:z.literal('http'),url}).strict(),
]).optional()}).strict()
const check=z.object({id,revision:z.number().int().nonnegative()}).strict()

export function editMcpConnection(runtime:Runtime,value:unknown){
 const input=edit.parse(value)
 const existing=input.id?runtime.config.toolConnections[input.id]:undefined
 if(input.id?(!existing||input.transport):!input.transport)throw new SettingsError('settings_conflict','The MCP deployment changed. Read the latest configuration.',409)
 if(input.webSearch){
  if(input.id||runtime.config.toolConnections['web-search'])throw new SettingsError('settings_conflict','网页检索服务已存在，请从列表管理。',409)
  if(!input.allowedTools.includes('web_search'))throw new SettingsError('settings_conflict','请选择 web_search 工具。')
 }
 const key=input.webSearch?'web-search':input.id??'mcp-'+randomUUID().slice(0,16)
 const transport=existing?.transport??input.transport!
 if(input.direct&&transport.kind!=='http'&&transport.kind!=='stdio')
  throw new SettingsError('restart_required','This transport is granted through the Worker profile.')
 const connection:ToolConnection=toolConnectionsSchema.parse({[key]:{
  ...(existing??{}),transport,label:input.label,enabled:input.enabled,
  ...(input.availableTools && {availableTools:[...new Set(input.availableTools)]}),
  allowedTools:[...new Set(input.allowedTools)],readOnlyTools:[...new Set(input.readOnlyTools)],
  assistantReadTools:[...new Set(input.assistantReadTools)],
 }})[key]!
 const saved=runtime.updateSettings(input.revision,{}, {id:key,connection,direct:input.direct})
 return {id:key,revision:saved.revision,direct:directConnectionEnabled(saved.config,key)}
}

export async function checkMcpConnection(runtime:Runtime,value:unknown){
 const input=check.parse(value)
 const revision=runtime.settings.current().revision
 if(input.revision!==revision)throw new SettingsError('settings_conflict','Read the latest MCP configuration before testing.',409)
 if(!runtime.config.work.network&&runtime.config.toolConnections[input.id]?.transport.kind==='http')
  throw new SettingsError('restart_required','The workspace has task network access turned off.')
 const tools=await runtime.toolConnections.inspect(input.id,true)
 if(runtime.settings.current().revision!==revision)throw new SettingsError('settings_conflict','MCP configuration changed during the test.',409)
 return {tools:tools.map(tool=>tool.name),revision}
}

export async function discoverMcpConnection(runtime:Runtime,value:unknown){
 const {revision,transport}=edit.pick({revision:true,transport:true}).required().strict().parse(value)
 const assertCurrent=()=>{
  if(runtime.settings.current().revision!==revision)throw new SettingsError('settings_conflict','设置已更新，请重新加载。',409)
 }
 assertCurrent()
 if(transport.kind==='http'&&!runtime.config.work.network)throw new SettingsError('restart_required','宿主已禁用任务联网。')
 const names=await discoverMcpToolNames({transport:transport.kind==='http'
   ? {...transport,fetch:connectionFetch()}
   : {...transport,env:runtime.config.work.network?childEnvironment():{}},maxWireBytes,timeoutMs:15000})
 assertCurrent()
 return {revision,tools:names.filter(name=>name.length>0&&name.length<=200).slice(0,150),total:names.length}
}

export function removeMcpConnection(runtime:Runtime,value:unknown){
 const {id,revision}=check.parse(value)
 const existing=runtime.config.toolConnections[id]
 if(!existing)throw new SettingsError('settings_conflict','服务已变更，请重新加载。',409)
 if(!['stdio','http'].includes(existing.transport.kind))throw new SettingsError('restart_required','请通过宿主管理此类服务。')
 const saved=runtime.updateSettings(revision,{}, {id,connection:null,direct:false})
 return {id,revision:saved.revision}
}
