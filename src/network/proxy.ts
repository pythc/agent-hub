import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {BlockList, isIP} from 'node:net'
import {z} from 'zod'

const manual = z.object({
  mode:z.literal('manual'),
  endpoint:z.string().trim().min(1).max(1024),
  username:z.string().trim().max(256).regex(/^[^:\x00-\x1f]*$/).default(''),
  password:z.string().max(2048).default(''),
  bypass:z.string().max(4096).default(''),
}).strict()
export const settings = z.union([manual,z.object({mode:z.enum(['auto','direct'])}).strict()])
export type Settings = z.infer<typeof settings>
export interface Routes {
  source:'direct'|'manual'|'environment'|'system'|'none'
  http?:string
  https?:string
  bypass:string[]
  issue?:'system_unavailable'|'invalid_proxy'|'pac_unsupported'
}
export const localHosts = ['localhost','127.0.0.1','::1','[::1]']
const split = (value='') => value.toLowerCase().split(/[\s,]+/).filter(Boolean)
const unbracket = (host:string) => host.replace(/^\[(.*)\]$/, '$1')

/** Only endpoint URLs are accepted. Never propagate a parser error containing user input. */
function endpoint(value:string, fromEnv=false){
  try {
    const url = new URL(value)
    if(!['http:','https:',...(fromEnv?['socks:','socks5:']:[])].includes(url.protocol) ||
      !url.hostname || url.pathname && url.pathname!=='/' || url.search || url.hash || url.port==='0' ||
      !fromEnv && (url.username || url.password || value.includes('@')))throw Error()
    decodeURIComponent(url.username)
    decodeURIComponent(url.password)
    return url
  }catch{throw Error('Invalid proxy endpoint')}
}

export function manualRoutes(input:Extract<Settings,{mode:'manual'}>):Routes{
  const url=endpoint(input.endpoint)
  if(Boolean(input.username)!==Boolean(input.password))throw Error('Proxy username and password must be supplied together')
  // URL setters preserve literal percent signs, while Undici decodes userinfo.
  url.username=encodeURIComponent(input.username)
  url.password=encodeURIComponent(input.password)
  const bypass=split(input.bypass)
  for(const item of bypass){
    if(item.includes('/')){
      const [host,bits,...rest]=item.split('/')
      const ip=isIP(host!)
      if(!ip||rest.length||!bits||!/^\d+$/.test(bits)||Number(bits)>(ip===6?128:32))throw Error('Invalid proxy subnet')
    }else if(item!=='*'&&!isIP(item)){
      const match=/^(\[[0-9a-f:]+\]|(?:\*?\.)?[-a-z0-9_]+(?:\.[-a-z0-9_]+)*\.?)(?::(\d+))?$/.exec(item)
      if(!match||item.startsWith('[')&&isIP(unbracket(match[1]!))!==6||
        match[2]&&(Number(match[2])<1||Number(match[2])>65535))throw Error('Invalid proxy exclusion')
    }
  }
  return {source:'manual',http:url.href,https:url.href,bypass}
}

export function environmentRoutes(env:NodeJS.ProcessEnv):Routes|undefined{
  const all=env.all_proxy||env.ALL_PROXY
  const http=env.http_proxy||env.HTTP_PROXY||all
  const https=env.https_proxy||env.HTTPS_PROXY||http
  if(!http&&!https)return
  const bypass=split(env.no_proxy??env.NO_PROXY)
  try{
    return {source:'environment',http:http?endpoint(http,true).href:undefined,https:https?endpoint(https,true).href:undefined,bypass}
  }catch{return {source:'environment',issue:'invalid_proxy',bypass}}
}

// scutil --proxy reports the effective network service (Wi-Fi, VPN, etc.).
// Never evaluate a PAC script inside the host.
export function macRoutes(text:string):Routes{
  const fields=new Map<string,string>(),bypass:string[]=[]
  if(!text.trim().startsWith('<dictionary>'))throw Error('Missing system proxy settings')
  let exceptions=false
  for(const raw of text.split('\n')){
    const line=raw.trim()
    if(line==='}'){exceptions=false;continue}
    const match=/^(\w+) : (.+)$/.exec(line)
    if(!match)continue
    const [,key,value]=match
    if(key==='ExceptionsList')exceptions=true
    else if(exceptions)bypass.push(value!.toLowerCase())
    else fields.set(key!,value!)
  }
  if(fields.get('ExcludeSimpleHostnames')==='1')bypass.push('<local>')
  const server=(kind:string)=>{
    if(fields.get(kind+'Enable')!=='1')return
    const host=fields.get(kind+'Proxy'),port=fields.get(kind+'Port')
    if(!host || /[\\/@?#\s]/.test(host) || !port || !/^\d+$/.test(port))throw Error()
    return endpoint((kind==='SOCKS'?'socks5':'http')+'://'+(isIP(host)===6?'['+host+']':host)+':'+port,true).href
  }
  if(fields.get('ProxyAutoConfigEnable')==='1'||fields.get('ProxyAutoDiscoveryEnable')==='1')
    return {source:'system',bypass,issue:'pac_unsupported'}
  try{
    const http=server('HTTP')??server('SOCKS'),https=server('HTTPS')??server('SOCKS')
    return {source:'system',http,https,bypass}
  }catch{return {source:'system',bypass,issue:'invalid_proxy'}}
}

export async function systemRoutes():Promise<Routes>{
  if(process.platform!=='darwin')return {source:'none',bypass:[]}
  const {stdout}=await promisify(execFile)('/usr/sbin/scutil',['--proxy'],{timeout:2000,env:{},maxBuffer:64*1024})
  return macRoutes(stdout)
}
export function autoBypass(env:NodeJS.ProcessEnv){return split(env.no_proxy??env.NO_PROXY)}

// Compile CIDR entries only when the policy changes, without resolving any remote host.
export function exclusions(entries:string[]){
  const addresses=new BlockList()
  const names:{host:string;port?:string;wildcard:boolean}[]=[]
  for(const entry of entries){
    if(entry==='*')return ()=>true
    const [ip,bits]=entry.split('/')
    if(bits!==undefined&&ip&&isIP(ip)){
      const v6=isIP(ip)===6
      if(/^\d+$/.test(bits)&&Number(bits)<=(v6?128:32))
        addresses.addSubnet(ip,Number(bits),v6?'ipv6':'ipv4')
      continue
    }
    const pair=isIP(entry)===6?null:/^(.+):(\d+)$/.exec(entry)
    const name=unbracket(pair?.[1]??entry).replace(/\.$/,'')
    names.push({host:name.replace(/^\*?\.?/,''),wildcard:!isIP(name),port:pair?.[2]})
  }
  return (url:URL)=>{
    const host=unbracket(url.hostname).toLowerCase().replace(/\.$/,'')
    const port=url.port||(url.protocol==='https:'?'443':'80')
    const version=isIP(host)
    if(host==='localhost'||host.endsWith('.localhost')||host==='::1'||version===4&&host.startsWith('127.')||
       /^::ffff:7f[0-9a-f]{2}:/.test(host))return true
    if(version&&addresses.check(host,version===6?'ipv6':'ipv4'))return true
    return names.some(rule=>(!rule.port||rule.port===port)&&(
      rule.host==='<local>'?!version&&!host.includes('.'):
      host===rule.host||rule.wildcard&&host.endsWith('.'+rule.host)))
  }
}

export function publicProxy(value?:string){
  if(!value)return
  const url=new URL(value)
  return url.protocol+'//'+url.host
}
export function childProxy(routes:Routes){
  if(routes.issue)throw Error('Proxy unavailable. Check host network settings.')
  const env:Record<string,string>={}
  const put=(name:string,value?:string)=>{if(value)env[name]=env[name.toLowerCase()]=value}
  put('HTTP_PROXY',publicProxy(routes.http))
  put('HTTPS_PROXY',publicProxy(routes.https))
  if(routes.http||routes.https){
    put('NO_PROXY',routes.bypass.includes('*')?'*':[...new Set([...localHosts,...routes.bypass])].join(','))
    if(![routes.http,routes.https].some(v=>v?.startsWith('socks')))env.NODE_USE_ENV_PROXY='1'
  }
  return env
}
