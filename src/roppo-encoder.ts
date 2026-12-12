import {spawn,type ChildProcessWithoutNullStreams} from 'node:child_process'
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {memoryJSON,validateMemoryVector} from './memory-vectors.ts'
import type {Config} from './config.ts'
import {stableDigest} from './sources.ts'
import {similarities,type Fact,type Scores} from './roppo-recall.ts'
import {safe} from './roppo-learning.ts'

// Optional offline encoder. No listening port, downloads, plugins or model
// scripts. Keep the worker warm only while requests are being received.
class LocalEncoder {
  private child?:ChildProcessWithoutNullStreams
  private idle?:NodeJS.Timeout
  private pending=new Map<number,{resolve:(x:number[][])=>void;reject:(e:Error)=>void}>()
  private sequence=0
  constructor(private directory:string){}
  close(){
    clearTimeout(this.idle)
    this.child?.kill()
    this.child=undefined
    for(const p of this.pending.values())p.reject(Error('offline_encoder_unavailable'))
    this.pending.clear()
  }
  private start(){
    const script=fileURLToPath(new URL('./roppo-encoder.py',import.meta.url))
    const worker=spawn('python3',['-B','-u',script,this.directory],{
      cwd:fileURLToPath(new URL('.',import.meta.url)),
      env:{HOME:process.env.HOME,PATH:process.env.PATH,LANG:'en_US.UTF-8',HF_HUB_OFFLINE:'1',
        TRANSFORMERS_OFFLINE:'1',TOKENIZERS_PARALLELISM:'false',HF_HUB_DISABLE_TELEMETRY:'1'}
    })
    this.child=worker
    const fail=()=>{if(this.child===worker)this.close()}
    worker.on('error',fail).on('exit',fail)
    worker.stdin.on('error',fail)
    worker.stderr.resume()
    createInterface({input:worker.stdout}).on('line',line=>{
      if(this.child!==worker)return
      try{
        const {id,vectors}=JSON.parse(line)
        this.pending.get(id)?.resolve(vectors.map(validateMemoryVector))
        this.pending.delete(id)
      }catch{fail()}
    })
    return worker
  }
  warm(){
    const child=this.child??this.start()
    clearTimeout(this.idle)
    this.idle=setTimeout(()=>this.close(),180000).unref()
    return child
  }
  run(input:string[],signal:AbortSignal){
    signal.throwIfAborted()
    if(this.pending.size>=32)throw Error('offline_encoder_busy')
    const child=this.warm(),id=++this.sequence
    // One timeout should not tear down another Bot's request or prevent the
    // model from finishing a cold start in the background.
    const abort=()=>{
      this.pending.get(id)?.reject(Error('offline_encoder_timeout'))
      this.pending.delete(id)
    }
    signal.addEventListener('abort',abort,{once:true})
    return new Promise<number[][]>((resolve,reject)=>{
      this.pending.set(id,{resolve,reject})
      child.stdin.write(JSON.stringify({id,input})+'\n')
    }).finally(()=>signal.removeEventListener('abort',abort))
  }
}

export class RoppoEncoder {
  private local?:LocalEncoder
  private cache=new Map<string,number[]>()
  private generation=0
  private retryAfter=0
  private identity=''
  invalidate(){this.generation++;this.cache.clear()}
  clear(){this.invalidate();this.local?.close();this.local=undefined;this.retryAfter=0}
  warm(config:Config['roppoMemory']){
    if(!config?.localModelDirectory||Date.now()<this.retryAfter)return
    const identity=stableDigest(config)
    if(this.identity!==identity){this.clear();this.identity=identity}
    try{(this.local??=new LocalEncoder(config.localModelDirectory)).warm()}catch{this.retryAfter=Date.now()+30000}
  }
  async score(config:Config['roppoMemory'],space:string,question:string,facts:Fact[],signal?:AbortSignal):Promise<Scores>{
    if(!config?.embedding&&!config?.localModelDirectory||!facts.length||!question.trim()||
      !safe(question)||Date.now()<this.retryAfter)return new Map()
    const identity=stableDigest(config)
    if(this.identity!==identity){this.clear();this.identity=identity}
    const generation=this.generation
    const deadline=AbortSignal.timeout(config.localModelDirectory?1800:2600)
    const stop=signal?AbortSignal.any([signal,deadline]):deadline
    // Cache keys include the principal and revision. No plaintext, vectors or
    // questions survive a process exit. Never retain query vectors.
    const key=(f:Fact)=>stableDigest([space,f.id,f.revision,f.text])
    const missing=facts.filter(f=>!this.cache.has(key(f)))
    const vectors=new Map(this.cache)
    try{
      const encode=async(input:string[]):Promise<number[][]>=>{
        stop.throwIfAborted()
        if(this.generation!==generation)throw Error('memory_changed')
        if(config.localModelDirectory)return (this.local??=new LocalEncoder(config.localModelDirectory)).run(input,stop)
        const data=await memoryJSON(config.embedding!,{model:config.embedding!.model,input},stop,'embedding')
        return data.data.sort((a:{index:number},b:{index:number})=>a.index-b.index).map((r:{embedding:unknown})=>validateMemoryVector(r.embedding))
      }
      let query:number[]|undefined
      for(let offset=0;offset<missing.length||!query;offset+=24){
        const batch=missing.slice(offset,offset+24)
        const input=batch.map(f=>f.text)
        if(!query)input.unshift(question.slice(0,512))
        const result=await encode(input)
        if(this.generation!==generation||result.length!==input.length)throw Error('memory_changed')
        query??=result.shift()!
        for(const [i,fact] of batch.entries()){
          const id=key(fact),vector=result[i]!
          vectors.set(id,vector)
          if(this.cache.size>=2048)this.cache.delete(this.cache.keys().next().value!)
          this.cache.set(id,vector)
        }
      }
      return similarities(facts,query,facts.map(f=>vectors.get(key(f))!))
    }catch{
      signal?.throwIfAborted()
      if(this.generation===generation&&!(this.local&&deadline.aborted))this.retryAfter=Date.now()+30000
      return new Map()
    }
  }
}
