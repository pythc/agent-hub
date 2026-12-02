import {z} from 'zod'
import {realpathSync} from 'node:fs'

const path=z.string().min(1).max(500)
const body=z.string().max(24_000)
const id=z.string().min(1).max(190)
const edit=z.object({path,before:body.min(1),after:body}).strict()
const change=z.union([edit,z.object({path,create:body}).strict()])
const workspaceActions=z.discriminatedUnion('action',[
 z.object({action:z.literal('search'),path:path.optional(),by:z.enum(['text','name']).optional(),query:z.string().min(1).max(300),requestId:id}).strict(),
 z.object({action:z.literal('read'),path,requestId:id}).strict(),
 z.object({action:z.literal('write'),path,text:body,requestId:id}).strict(),
 z.object({action:z.literal('edit'),...edit.shape,requestId:id}).strict(),
 z.object({action:z.literal('patch'),changes:z.array(change).min(1).max(8),requestId:id}).strict(),
])
// A flat schema is shared by the progressive Ajv validator and the legacy MCP
// bridge. The host still validates the exact fields for each action after
// stripping presentation-only metadata such as pendingNotice.
export const workspaceInput=z.object({
 action:z.enum(['search','read','write','edit','patch']),requestId:id,
 path:path.optional(),by:z.enum(['text','name']).optional(),query:z.string().min(1).max(300).optional(),
 text:body.optional(),before:edit.shape.before.optional(),after:body.optional(),changes:z.array(change).min(1).max(8).optional(),
}).strict().refine(v=>workspaceActions.safeParse(v).success&&Buffer.byteLength(JSON.stringify(v))<=32_000,
 'Use the fields required by the selected workspace action (maximum 32 kB)')

export const webInput=z.object({
 urls:z.array(z.string().max(2000)).min(1).max(4),requestId:id,
}).strict().refine(v=>v.urls.every(s=>{
 try{const u=new URL(s);return (u.protocol==='https:'||u.protocol==='http:')&&!u.username&&!u.password&&!u.hash}
 catch{return false}
}),'Use HTTP(S) URLs without credentials or fragments')

export const workspaceTool='superagent_workspace'
export const webFetchTool='superagent_web_fetch'
export type DevelopmentTool=typeof workspaceTool|typeof webFetchTool
export const workspaceDefinition={
 name:workspaceTool,
 description:'Search with query and by=text (default) or by=name (filename substring), optionally under a relative path. Write a new UTF-8 file with path and text. Edit one exact unique text span with path, before and after. Patch up to eight distinct files using changes [{path,before,after} or {path,create}]. Read one exact relative UTF-8 file with path (at most 2048 characters, with a truncation flag). Use directory/ in superagent_read for listing. A patch checks every match before writing; it is not a filesystem transaction. Deletions, renames, binaries and external directories are outside this tool. Uses the managed command sandbox and job receipts; shared writes require the usual authorization.',
 validator:workspaceInput,schema:z.toJSONSchema(workspaceInput,{target:'draft-7',io:'input'}),
}
export const webDefinition={
 name:webFetchTool,
 description:'Fetch up to four explicit HTTP(S) URLs with GET in the managed command sandbox. Requires the usual network authorization; redirects, credentials and binary responses are not supported. Returns each status and up to 24 KiB of raw text (including HTML). Use the browser for signed-in or rendered pages.',
 validator:webInput,schema:z.toJSONSchema(webInput,{target:'draft-7',io:'input'}),
}

// Fixed programs, never generated code. The only untrusted bytes are a quoted
// argv item. Run them in WorkManager, not in the host's privileged process.
const workspaceProgram=String.raw`
const fs=require('node:fs'), p=require('node:path')
const args=JSON.parse(process.argv[1]),root=fs.realpathSync('.')
const skip=new Set(['.git','.superagent','node_modules'])
const maximum=1024*1024
function scoped(rel,allowMissing=false){
 if(rel==='.')return root
 const parts=rel.split('/')
 if(p.isAbsolute(rel)||parts.some(x=>!x||x==='.'||x==='..'||skip.has(x)||x.includes('\\')||x.includes('\0')))
  throw Error('Use a relative task path outside private and dependency directories')
 let target=root
 for(const [i,part] of parts.entries()){
  target=p.join(target,part)
  const stat=fs.lstatSync(target,{throwIfNoEntry:false})
  if(!stat&&allowMissing&&i===parts.length-1)return target
  if(!stat||stat.isSymbolicLink())throw Error('Path does not exist or crosses a symbolic link')
 }
 return target
}
function read(file,write=false){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK)
 try{
  const st=fs.fstatSync(fd)
  if(!st.isFile()||st.size>maximum||write&&st.nlink!==1)throw Error('Expected a bounded regular text file')
  const buf=Buffer.alloc(st.size+1)
  const n=fs.readSync(fd,buf,0,buf.length,0)
  if(n!==st.size||buf.subarray(0,n).includes(0))throw Error('Expected an unchanged UTF-8 text file')
  return {value:new TextDecoder('utf8',{fatal:true,ignoreBOM:true}).decode(buf.subarray(0,n)),stat:st}
 }finally{fs.closeSync(fd)}
}
function search(){
 let visited=0,bytes=0,truncated=false
 const matches=[]
 const stack=[scoped(args.path||'.')]
 while(stack.length){
  if(visited++>=5000||matches.length>=100){truncated=true;break}
  const file=stack.pop()
  const info=fs.lstatSync(file)
  if(info.isDirectory()){
   const dir=fs.opendirSync(file)
   try{for(let ent;(ent=dir.readSync());){
    if(ent.name.startsWith('.')||skip.has(ent.name)||(!ent.isFile()&&!ent.isDirectory()))continue
    if(stack.length+visited>=5000){truncated=true;break}
    stack.push(p.join(file,ent.name))
   }}finally{dir.closeSync()}
   continue
  }
  if(!info.isFile())continue
  if(args.by==='name'){
   if(p.basename(file).includes(args.query))matches.push({path:p.relative(root,file)})
   continue
  }
  if(info.size>maximum)continue
  if((bytes+=info.size)>16*maximum){truncated=true;break}
  let value
  try{value=read(file).value}catch{continue}
  const lines=value.split('\n')
  for(let i=0;i<lines.length;i++){
   const col=lines[i].indexOf(args.query)
   if(col<0)continue
   if(matches.length>=100){truncated=true;break}
   const start=Math.max(0,col-100)
   matches.push({path:p.relative(root,file),line:i+1,column:col+1,text:lines[i].slice(start,start+420)})
  }
 }
 return {matches,truncated}
}
function prepared(change){
 if(change.path==='.')throw Error('Expected a file path')
 const create=Object.hasOwn(change,'create')
 const file=scoped(change.path,create)
 if(create){
  if(fs.lstatSync(file,{throwIfNoEntry:false}))throw Error('Write creates new files only')
  return {file,value:change.create}
 }
 const {value,stat}=read(file,true)
 const at=value.indexOf(change.before)
 if(at<0||value.indexOf(change.before,at+1)>=0)throw Error('Edit precondition failed: expected one exact match in '+change.path)
 return {file,original:value,value:value.slice(0,at)+change.after+value.slice(at+change.before.length),stat}
}
function update(item){
 if(!item.stat){fs.writeFileSync(item.file,item.value,{flag:'wx'});return}
 const current=read(item.file,true)
 if(current.stat.ino!==item.stat.ino||current.stat.dev!==item.stat.dev||current.value!==item.original)
  throw Error('File changed during edit')
 const dir=fs.mkdtempSync(p.join(p.dirname(item.file),'.roppo-edit-'))
 try{
  const next=p.join(dir,'next')
  fs.writeFileSync(next,item.value,{flag:'wx',mode:item.stat.mode&0o777})
  fs.chmodSync(next,item.stat.mode&0o777)
  fs.renameSync(next,item.file)
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
}
try{
 if(args.action==='search')console.log(JSON.stringify(search()))
 else if(args.action==='read'){
  const {value}=read(scoped(args.path))
  let text='', count=0
  for(const char of value){if(count===2048)break;text+=char;count++}
  console.log(JSON.stringify({path:args.path,text,truncated:text.length<value.length}))
 }
 else{
  const changes=args.action==='patch'?args.changes:args.action==='write'?[{path:args.path,create:args.text}]:[args]
  const items=changes.map(prepared)
  if(new Set(items.map(x=>x.file)).size!==items.length)throw Error('Use one change per file')
  for(const item of items)update(item)
  console.log(JSON.stringify({updated:changes.map(x=>x.path)}))
 }
}catch(error){console.error(error.message);process.exitCode=1}
`
const webProgram=String.raw`
const {urls}=JSON.parse(process.argv[1]),max=24*1024
async function get(url){
 try{
  const response=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(10_000)})
  const type=response.headers.get('content-type')||''
  if(!response.ok||!/^(?:text\/|application\/(?:json|xml|(?:[^;]+\+)(?:json|xml))(?:\s*;|$))/i.test(type)){
   await response.body?.cancel()
   return {url,status:response.status,type,text:null}
  }
  const body=response.body?.getReader()
  const decoder=new TextDecoder()
  let bytes=0,text='',truncated=false
  if(body)while(true){
   const {value,done}=await body.read()
   if(done)break
   const n=Math.min(value.length,max-bytes)
   text+=decoder.decode(value.subarray(0,n),{stream:true})
   bytes+=n
   if(n<value.length){truncated=true;await body.cancel();break}
  }
  return {url,status:response.status,type,text:text+decoder.decode(),truncated}
 }catch{return {url,error:'Fetch failed, timed out or redirected'}}
}
Promise.all(urls.map(get)).then(results=>console.log(JSON.stringify({results})))
`

const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'"
const runtime=quote(realpathSync(process.execPath))
export function workspaceCommand({requestId:_requestId,...args}:z.infer<typeof workspaceInput>){
 return runtime+' -e '+quote(workspaceProgram)+' -- '+quote(JSON.stringify(args))
}
export function webFetchCommand({requestId:_requestId,...args}:z.infer<typeof webInput>){
 return runtime+' -e '+quote(webProgram)+' -- '+quote(JSON.stringify(args))
}
