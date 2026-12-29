import {existsSync, lstatSync, readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {Agent, Dispatcher, ProxyAgent} from 'undici'
import {z} from 'zod'
import {atomicPrivateFile} from '../managed-config.ts'
import {networkScope} from './context.ts'
import {
  autoBypass,childProxy,environmentRoutes,exclusions,manualRoutes,publicProxy,settings,systemRoutes,
  type Routes,type Settings,
} from './proxy.ts'

class RoutingDispatcher extends Dispatcher {
  constructor(private resolve:(target:URL)=>Dispatcher){super()}
  override dispatch(options:Dispatcher.DispatchOptions,handler:Dispatcher.DispatchHandler){
    // Resolve every dispatch, including redirects and long-lived MCP clients.
    return this.resolve(new URL(String(options.origin))).dispatch(options,handler)
  }
}

const change=z.object({revision:z.string(),settings,keepPassword:z.boolean().optional()}).strict()
type Options={env?:NodeJS.ProcessEnv; system?:()=>Promise<Routes>; intervalMs?:number}
export class HostNetwork {
  private readonly file:string
  private readonly env:NodeJS.ProcessEnv
  private readonly system:()=>Promise<Routes>
  private readonly intervalMs:number
  private timer?:ReturnType<typeof setInterval>
  private reading?:Promise<Routes>
  private closed=false
  private revision=randomUUID()
  private config:Settings
  private routes:Routes={source:'none',bypass:[]}
  private excluded=exclusions([])
  private pools=new Map<string,Dispatcher>()
  private regular=new RoutingDispatcher(url=>this.pool(url,false))
  private streaming=new RoutingDispatcher(url=>this.pool(url,true))

  private constructor(dir:string,options:Options){
    this.file=join(dir,'network.json')
    this.env=options.env??process.env
    this.system=options.system??systemRoutes
    this.intervalMs=options.intervalMs??5000
    try{
      if(existsSync(this.file)&&!lstatSync(this.file).isFile())throw Error()
      this.config=existsSync(this.file)?settings.parse(JSON.parse(readFileSync(this.file,'utf8'))):{mode:'auto'}
    }catch{throw Error('Invalid host network settings')}
  }
  static async open(dir:string,options:Options={}){
    const network=new HostNetwork(dir,options)
    await network.refresh()
    network.watch()
    return network
  }
  private watch(){
    clearInterval(this.timer)
    if(this.config.mode==='auto'&&this.intervalMs>0&&(process.platform==='darwin'||this.system!==systemRoutes))
      this.timer=setInterval(()=>void this.refresh(),this.intervalMs).unref()
  }
  private async resolve(config:Settings):Promise<Routes>{
    if(config.mode==='direct')return {source:'direct',bypass:[]}
    if(config.mode==='manual')return manualRoutes(config)
    const env=environmentRoutes(this.env)
    if(env)return env
    try{
      this.reading??=this.system().finally(()=>{this.reading=undefined})
      const value=await this.reading
      return {...value,bypass:[...new Set([...value.bypass,...autoBypass(this.env)])]}
    }catch{return {source:'system',bypass:[],issue:'system_unavailable'}}
  }
  private install(routes:Routes){
    if(JSON.stringify(routes)===JSON.stringify(this.routes))return
    this.excluded=exclusions(routes.bypass)
    this.routes=routes
    this.drain()
  }
  private drain(){
    // close() allows already dispatched responses (including SSE) to finish.
    for(const pool of this.pools.values())void pool.close().catch(()=>{})
    this.pools.clear()
  }
  async refresh(){
    const current=this.config
    const routes=await this.resolve(current)
    if(current===this.config&&!this.closed)this.install(routes)
  }
  async save(value:unknown,authorize:()=>void){
    const {revision,settings:next,keepPassword}=change.parse(value)
    if(keepPassword){
      const previous=this.config
      if(previous.mode!=='manual'||next.mode!=='manual'||!previous.password||next.password||
         previous.endpoint!==next.endpoint||previous.username!==next.username)
        throw Error('Re-enter proxy credentials when changing the endpoint or username')
      next.password=previous.password
    }
    const routes=await this.resolve(next)
    authorize()
    if(this.closed||revision!==this.revision)throw Error('Network settings changed. Reload and try again.')
    atomicPrivateFile(this.file,JSON.stringify(next)+'\n')
    this.config=next
    this.revision=randomUUID()
    this.install(routes)
    this.watch()
    return this.view()
  }
  view(){
    const c=this.config,r=this.routes
    return {
      revision:this.revision,mode:c.mode,source:r.source,issue:r.issue,
      http:publicProxy(r.http),https:publicProxy(r.https),
      ...(c.mode==='manual'&&{endpoint:c.endpoint,username:c.username,hasPassword:!!c.password,bypass:c.bypass}),
    }
  }
  private route(url:URL){
    if(this.excluded(url))return
    if(this.routes.issue)throw Error('Host proxy unavailable')
    return url.protocol==='https:'?this.routes.https:this.routes.http
  }
  private pool(url:URL,stream:boolean){
    if(this.closed)throw Error('Network transport closed')
    const proxy=this.route(url)
    const id=(stream?'stream:':'regular:')+(proxy??'direct')
    let pool=this.pools.get(id)
    if(!pool){
      const options=stream?{headersTimeout:0,bodyTimeout:0}:{}
      pool=proxy?new ProxyAgent({...options,uri:proxy}):new Agent(options)
      this.pools.set(id,pool)
    }
    return pool
  }
  dispatcher(stream=false){return stream?this.streaming:this.regular}
  readonly fetch:typeof fetch=(input,init)=>{
    const options:RequestInit & {dispatcher:Dispatcher}={...init,dispatcher:this.regular}
    return globalThis.fetch(input,options)
  }
  child(){return childProxy(this.routes)}
  run<T>(action:()=>T){return networkScope.run(this,action)}
  close(){this.closed=true;clearInterval(this.timer);this.drain()}
}
