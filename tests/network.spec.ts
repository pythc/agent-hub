import {createServer,type Server,type ServerResponse} from 'node:http'
import {connect,type Socket} from 'node:net'
import {mkdtempSync,readFileSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {afterEach,expect,it,vi} from 'vitest'
import {Agent} from 'undici'
import {HostNetwork} from '../src/network/host.ts'
import {childEnvironment,hostFetch,networkRequest} from '../src/network/context.ts'
import {environmentRoutes,exclusions,macRoutes,type Routes} from '../src/network/proxy.ts'
import {SubscriptionAccounts} from '../src/backends/subscription.ts'
import {configuredMcpTransport} from '../src/connector-transport.ts'
import {toolConnectionsSchema} from '../src/connector-config.ts'
import {Runtime} from '../src/runtime.ts'
import {configSchema} from '../src/config.ts'
import {serve} from '../src/server.ts'

const cleanup:(()=>unknown)[]=[]
afterEach(async()=>{
  vi.unstubAllGlobals()
  for(const close of cleanup.splice(0).reverse())await close()
})
function root(){
  const dir=mkdtempSync(join(tmpdir(),'roppo-network-'))
  cleanup.push(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
async function listen(server:Server){
  const sockets=new Set<Socket>()
  server.on('connection',s=>{sockets.add(s);s.on('close',()=>sockets.delete(s))})
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok))
  cleanup.push(()=>{for(const s of sockets)s.destroy();server.close()})
  return (server.address() as {port:number}).port
}
async function proxy(port:number){
  const hits:string[]=[],auth:string[]=[]
  const server=createServer()
  server.on('connect',(req,socket,head)=>{
    hits.push(req.url!);auth.push(req.headers['proxy-authorization']??'')
    const dest=connect(port,'127.0.0.1',()=>{
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if(head.length)dest.write(head)
      socket.pipe(dest);dest.pipe(socket)
    })
    socket.on('error',()=>dest.destroy());dest.on('error',()=>socket.destroy())
    socket.on('close',()=>dest.destroy())
  })
  return {url:'http://127.0.0.1:'+await listen(server),hits,auth}
}
async function open(dir:string,system:()=>Promise<Routes>,env:NodeJS.ProcessEnv={}){
  const host=await HostNetwork.open(dir,{system,env,intervalMs:0})
  cleanup.push(()=>host.close())
  return host
}
const none=async():Promise<Routes>=>({source:'none',bypass:[]})
it('parses macOS exceptions, protocol-specific proxies and environment precedence',async()=>{
  const routes=macRoutes('<dictionary> {\n ExceptionsList : <array> {\n 0 : *.local\n 1 : 10.0.0.0/8\n }\n HTTPSEnable : 1\n HTTPSProxy : 127.0.0.1\n HTTPSPort : 3128\n ExcludeSimpleHostnames : 1\n}')
  expect(routes).toMatchObject({https:'http://127.0.0.1:3128/',http:undefined,source:'system'})
  const skip=exclusions([...routes.bypass,'[2001:db8::1]:8443','.corp.example','intranet.example','specific.test:80'])
  for(const name of ['127.0.0.2','[::1]','[::ffff:127.0.0.1]','localhost.','x.localhost','printer','thing.local','10.3.4.5','[2001:db8::1]:8443','a.corp.example','dev.intranet.example','specific.test'])
    expect(skip(new URL('http://'+name)),name).toBe(true)
  for(const name of ['a.notlocal','100.2.3.4','specific.test:443','[2001:db8::1]','notcorp.example'])
    expect(skip(new URL('http://'+name)),name).toBe(false)
  const system=vi.fn(async()=>routes)
  const n=await open(root(),system,{http_proxy:'http://low:1',HTTP_PROXY:'http://high:2',HTTPS_PROXY:'http://tls:3'})
  expect(system).not.toHaveBeenCalled()
  expect(n.view()).toMatchObject({http:'http://low:1',https:'http://tls:3',source:'environment'})
  expect(n.child().no_proxy).toContain('::1')
  expect(environmentRoutes({ALL_PROXY:'garbage'})).toMatchObject({issue:'invalid_proxy'})
  expect(macRoutes('<dictionary> {\nProxyAutoConfigEnable : 1\n}').issue).toBe('pac_unsupported')
})
it('routes regular, unbounded and captured MCP requests and drains active streams when the system changes',async()=>{
  let finish:ServerResponse|undefined
  const local=await listen(createServer((req,res)=>{
    if(req.url==='/stream'){finish=res;res.write('part ')}
    else res.end('ok')
  }))
  const a=await proxy(local),b=await proxy(local)
  let use=a
  const n=await open(root(),async()=>({source:'system',http:use.url,bypass:[]}))
  const fallback=new Agent({headersTimeout:0,bodyTimeout:0})
  cleanup.push(()=>fallback.destroy())
  const stream=await n.run(()=>networkRequest('http://model.invalid/stream',{},fallback))
  expect(a.hits).toEqual(['model.invalid:80'])
  const mcp=n.run(()=>configuredMcpTransport(toolConnectionsSchema.parse({
    example:{transport:{kind:'http',url:'https://tools.invalid'},allowedTools:['read']},
  }).example!))
  use=b;await n.refresh()
  await n.run(async()=>{
    expect(await (await hostFetch('http://127.0.0.1:'+local)).text()).toBe('ok')
    expect(await (await hostFetch('http://catalog.invalid')).text()).toBe('ok')
    expect(await (await networkRequest('http://model.invalid',{},fallback)).text()).toBe('ok')
  })
  if(mcp.kind!=='http')throw Error()
  expect(await (await mcp.fetch!('http://tools.invalid')).text()).toBe('ok')
  expect(b.hits).toEqual(['catalog.invalid:80','model.invalid:80','tools.invalid:80'])
  finish!.end('done')
  expect(await stream.text()).toBe('part done')
  expect(a.hits).toHaveLength(1)
})
it('keeps proxy secrets private, validates saved credentials, isolates hosts and supports explicit direct mode',async()=>{
  const dir=root(),local=await listen(createServer((_req,res)=>res.end('ok'))),p=await proxy(local)
  const n=await open(dir,none,{HTTP_PROXY:'http://u:env-pass@foo:9000'})
  const other=await open(root(),none)
  const save=(settings:unknown,keepPassword=false)=>n.save({revision:n.view().revision,settings,keepPassword},()=>{})
  expect(JSON.stringify([n.view(),n.child()])).not.toContain('env-pass')
  const manual={mode:'manual',endpoint:p.url,username:'user',bypass:'*.corp'}
  const settings=await save({...manual,password:'secret@%pass'})
  expect(JSON.stringify([settings,n.child()])).not.toContain('secret')
  expect(statSync(join(dir,'network.json')).mode&0o777).toBe(0o600)
  await save({...manual,bypass:'.example'},true)
  await expect(save({...manual,endpoint:'http://example.com'},true)).rejects.toThrow('Re-enter')
  await expect(save({...manual,endpoint:'http://u:pass@host'})).rejects.toThrow('Invalid proxy endpoint')
  await expect(n.save({revision:settings.revision,settings:{mode:'direct'}},()=>{})).rejects.toThrow('changed')
  const reload=await open(dir,none)
  const [a,b]=await Promise.all([reload.run(async()=>{await Promise.resolve();return childEnvironment()}),other.run(async()=>childEnvironment())])
  expect(a.HTTP_PROXY).toBe(p.url)
  expect(reload.run(()=>childEnvironment({PATH:'bin',HTTPS_PROXY:'secret'},false))).toEqual({PATH:'bin'})
  const connection=toolConnectionsSchema.parse({
    shell:{transport:{kind:'stdio',command:'tool',args:[],env:{}},allowedTools:['read']},
  }).shell!
  const allowed=reload.run(()=>configuredMcpTransport(connection,undefined,true))
  const denied=reload.run(()=>configuredMcpTransport(connection,undefined,false))
  expect(allowed).toMatchObject({kind:'stdio',env:{HTTP_PROXY:p.url,NODE_USE_ENV_PROXY:'1'}})
  expect(JSON.stringify(allowed)).not.toContain('secret')
  expect(denied.kind==='stdio'&&denied.env).toEqual({})
  expect(b.HTTP_PROXY).toBeUndefined()
  expect(await (await reload.fetch('http://model.invalid')).text()).toBe('ok')
  expect(p.auth).toEqual(['Basic '+Buffer.from('user:secret@%pass').toString('base64')])
  await save({mode:'direct'})
  expect(n.run(()=>childEnvironment({PATH:'bin',NODE_USE_ENV_PROXY:'1',https_proxy:'http://old:12',ALL_PROXY:'http://old:2'}))).toEqual({PATH:'bin'})
  expect(await (await n.fetch('http://127.0.0.1:'+local)).text()).toBe('ok')
  expect(p.hits).toHaveLength(1)
})
it('does not bypass an unavailable system policy and keeps loopback available',async()=>{
  const port=await listen(createServer((_,res)=>res.end('ok')))
  const n=await open(root(),async()=>{throw Error('private')})
  expect(n.view().issue).toBe('system_unavailable')
  await expect(n.fetch('http://model.invalid')).rejects.toThrow()
  expect(await (await n.fetch('http://127.0.0.1:'+port)).text()).toBe('ok')
})
it('records the exact failed sign-in stage without reflecting credentials or upstream text',async()=>{
  const accounts=new SubscriptionAccounts(root(),async()=>new Response('private error',{status:403}))
  cleanup.push(()=>accounts.close())
  const login=await accounts.begin('test')
  const url=new URL(login.url),callback=new URL(url.searchParams.get('redirect_uri')!)
  callback.search=new URLSearchParams({state:login.attempt,code:'sensitive',client_id:'test-client'}).toString()
  expect((await fetch(callback)).status).toBe(400)
  const result=accounts.status(login.attempt)
  expect(result).toMatchObject({status:'failed',stage:'exchange',httpStatus:403,error:'http_error'})
  expect(JSON.stringify(result)).not.toMatch(/private|sensitive/)
})
it('requires operator access and limits diagnostics to public metadata and issuer keys',async()=>{
  const cwd=root(),config=configSchema.parse({stateDir:join(cwd,'state'),port:0,work:{sandboxDriver:'disabled',network:false},sources:[{id:'local',kind:'local',cwd,allowedActors:['operator']}]})
  const n=await open(config.stateDir,none)
  const host=await serve(new Runtime(config),{},n)
  cleanup.push(()=>host.shutdown())
  const token=readFileSync(host.tokenPath,'utf8').trim()
  const headers={authorization:'Bearer '+token,'content-type':'application/json'}
  const get=fetch
  const post=(path:string,body:unknown)=>get(host.url+path,{headers,method:'POST',body:JSON.stringify(body)})
  expect((await get(host.url+'/network')).status).toBe(401)
  expect((await get(host.url+'/network',{method:'POST'})).status).toBe(401)
  const {revision}=await (await get(host.url+'/network',{headers})).json()
  expect((await post('/network',{revision,settings:{mode:'direct'}})).status).toBe(200)
  expect((await post('/network/check',{url:'http://user.invalid'})).status).toBe(400)
  const urls:string[]=[]
  vi.stubGlobal('fetch',async(input:URL,init:RequestInit)=>{
    urls.push(String(input))
    expect(init.headers).toBeUndefined()
    return Response.json({issuer:'https://auth.openai.com',jwks_uri:'https://auth.openai.com/keys',keys:[{kid:'secret'}]})
  })
  const r=await (await post('/network/check',{})).json()
  expect(urls).toEqual(['https://auth.openai.com/.well-known/openid-configuration','https://auth.openai.com/keys'])
  expect(r).toMatchObject({network:{mode:'direct'},metadata:{status:200},keys:{status:200}})
  expect(JSON.stringify(r)).not.toContain('secret')
})
it('preserves network scope through the loopback callback and reports a failed JWKS fetch separately',async()=>{
  const dir=root()
  const n=await open(dir,none)
  const accounts=new SubscriptionAccounts(dir)
  cleanup.push(()=>accounts.close())
  const login=await n.run(()=>accounts.begin('test'))
  const url=new URL(login.url),callback=new URL(url.searchParams.get('redirect_uri')!)
  callback.search=new URLSearchParams({state:login.attempt,code:'fake',client_id:'test-client'}).toString()
  const send=globalThis.fetch
  const requests:unknown[]=[]
  vi.stubGlobal('fetch',async(input:string,init:{dispatcher:unknown})=>{
    requests.push(init.dispatcher)
    if(input.endsWith('/token'))return Response.json({id_token:'e30.e30.test'})
    if(input.endsWith('openid-configuration'))return Response.json({issuer:'https://auth.openai.com',jwks_uri:'https://auth.openai.com/keys'})
    return new Response('rejected',{status:403})
  })
  expect((await send(callback)).status).toBe(400)
  expect(requests).toHaveLength(3)
  for(const dispatcher of requests)expect(dispatcher).toBe(n.dispatcher())
  expect(accounts.status(login.attempt)).toMatchObject({status:'failed',stage:'keys',httpStatus:403})
})
it('keeps a required proxy failure from falling through to a direct connection',async()=>{
  const port=await listen(createServer((_,res)=>res.end('direct')))
  const p=createServer()
  let attempts=0
  p.on('connect',(_req,socket)=>{attempts++;socket.end('HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n')})
  const n=await open(root(),none,{HTTP_PROXY:'http://127.0.0.1:'+await listen(p)})
  await expect(n.fetch('http://test.invalid:'+port,{signal:AbortSignal.timeout(2000)})).rejects.toThrow()
  expect(attempts).toBeGreaterThan(0)
})
