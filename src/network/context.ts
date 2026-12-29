import {AsyncLocalStorage} from 'node:async_hooks'
import type {Dispatcher} from 'undici'
import type {HostNetwork} from './host.ts'

/** Scope network policy to one host. Never mutate the process dispatcher or process.env. */
export const networkScope=new AsyncLocalStorage<HostNetwork>()

export function networkRequest(input:Parameters<typeof fetch>[0],init?:RequestInit,stream?:Dispatcher){
  const dispatcher=networkScope.getStore()?.dispatcher(Boolean(stream))??stream
  const options:RequestInit & {dispatcher?:Dispatcher}={...init,...(dispatcher&&{dispatcher})}
  return globalThis.fetch(input,options)
}
export const hostFetch:typeof fetch=(input,init)=>networkRequest(input,init)

/** Capture the host at connection time, including calls made later by the MCP SDK. */
export function connectionFetch(){
  return networkScope.getStore()?.fetch??hostFetch
}

export function childEnvironment(base:NodeJS.ProcessEnv={},allowed=true){
  const network=networkScope.getStore()
  const env:Record<string,string>={}
  for(const [name,value] of Object.entries(base))if(value!==undefined)env[name]=value
  if(network||!allowed){
    for(const key of Object.keys(env))if(/^(?:(?:https?|all|no)_proxy|node_use_env_proxy)$/i.test(key))delete env[key]
    if(network&&allowed)Object.assign(env,network.child())
  }
  return env
}
