import {afterEach,expect,it} from 'vitest'
import {mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createServer} from 'node:http'
import {workspaceCommand,workspaceInput,webFetchCommand,webInput} from '../src/worker-development-tools.ts'

const run=promisify(execFile),roots:string[]=[]
afterEach(()=>{for(const dir of roots.splice(0))rmSync(dir,{recursive:true,force:true})})
it('preflights exact multi-file patches and treats quoted text as data',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'roppo-dev-tools-'));roots.push(cwd)
 writeFileSync(join(cwd,'one.txt'),'unique marker\n')
 writeFileSync(join(cwd,'two.txt'),'repeat repeat\n')
 const changes=[{path:'one.txt',before:'unique marker',after:"one 'quoted' $(false) 中文"},{path:'two.txt',before:'repeat',after:'ambiguous'}]
 const command=(v:unknown)=>workspaceCommand(workspaceInput.parse(v))
 const patch=(parts:unknown[])=>run('/bin/sh',['-c',command({action:'patch',changes:parts,requestId:'test'})],{cwd})
 await expect(patch(changes)).rejects.toThrow(/one exact match/)
 expect(readFileSync(join(cwd,'one.txt'),'utf8')).toBe('unique marker\n')
 await patch([changes[0],{path:'created.txt',create:'new file'}])
 expect(readFileSync(join(cwd,'one.txt'),'utf8')).toBe("one 'quoted' $(false) 中文\n")
 expect(readFileSync(join(cwd,'created.txt'),'utf8')).toBe('new file')
})
it('fetches a bounded batch from a loopback fixture without following redirects',async()=>{
 let redirected=false
 const web=createServer((req,res)=>{
  if(req.url==='/redirect'){res.writeHead(302,{location:'/must-not-follow'}).end();return}
  if(req.url==='/must-not-follow')redirected=true
  res.writeHead(200,{'content-type':'text/plain'}).end(req.url==='/large'?'x'.repeat(30_000):'fixture text')
 })
 await new Promise<void>(resolve=>web.listen(0,'127.0.0.1',resolve))
 try{
  const base='http://127.0.0.1:'+(web.address() as {port:number}).port
  const args=webInput.parse({urls:['/text','/large','/redirect'].map(path=>base+path),requestId:'fixture'})
  const {stdout}=await run('/bin/sh',['-c',webFetchCommand(args)])
  const {results}=JSON.parse(stdout)
  expect(results[0]).toMatchObject({status:200,text:'fixture text',truncated:false})
  expect(results[1]).toMatchObject({status:200,truncated:true})
  expect(results[1].text).toHaveLength(24*1024)
  expect(results[2]).toMatchObject({error:expect.stringContaining('redirected')})
  expect(redirected).toBe(false)
 }finally{web.closeAllConnections();await new Promise<void>(resolve=>web.close(()=>resolve()))}
})

it('finds a filename without knowing its directory or any matching text',async()=>{
 const cwd=mkdtempSync(join(tmpdir(),'roppo-dev-tools-find-'));roots.push(cwd)
 const path='packages/widget/src/deep-marker.txt'
 mkdirSync(join(cwd,'packages/widget/src'),{recursive:true})
 writeFileSync(join(cwd,path),'内容里没有查询的文件名')
 const args=workspaceInput.parse({action:'search',by:'name',query:'deep-marker.txt',requestId:'find'})
 const {stdout}=await run('/bin/sh',['-c',workspaceCommand(args)],{cwd})
 expect(JSON.parse(stdout)).toEqual({matches:[{path}],truncated:false})
})
