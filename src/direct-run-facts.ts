import { DirectDiagnostics, type DiagnosticSource } from './direct-diagnostics.ts'
/** Host observations only. Neither the model nor a tool's prose can certify a revision. */
export type RunMeter = {
  spent: number
  heldEstimate: number
  limit?: number
  remainingSeconds?: number
  incomplete: boolean
  low?: boolean
  // Optional reserve for one further call by this actor, in the host's own units.
  requestReserve?: number
}
export type RunContract = {
  diagnostics?: DiagnosticSource
  /** Bind a separate set of trusted observers for each Direct actor. */
  feedback?: (actor:{runId:string;agentId?:string})=>import('#roppo-harness').RuntimeFeedback|undefined
  meter?: (agentId?:string) => RunMeter
  // Caller-supplied, opaque output identifiers. Presence never counts as verification.
  outputs?: () => readonly {id:string; present:boolean|null}[]
  // Exact opaque IDs, including the verifier inputs/environment in the protocol revision.
  delivery?: () => { revision?: string; protocol: string; submitted?: string }
}
type Verified = {revision:string; protocol:string}
const natural=(x:number)=>Number.isSafeInteger(x) && x>=0
const valid=(id:string)=>typeof id==='string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(id)
type MeterSnapshot = {
  spent?:number
  heldEstimate?:number
  limit?:number
  remainingSeconds?:number
  incomplete:boolean
  low?:boolean
  remainingEstimate?:number
  atCurrentReserve?:{tokensPerRequest:number; estimatedRequests:number}
}
function readMeter(get:NonNullable<RunContract['meter']>,agentId?:string):MeterSnapshot {
  try {
    const {spent,heldEstimate,limit,remainingSeconds,incomplete,low,requestReserve}=get(agentId)
    if(natural(spent) && natural(heldEstimate) && (limit===undefined || natural(limit)) &&
        (remainingSeconds===undefined || natural(remainingSeconds)) && typeof incomplete==='boolean'){
      const remainingEstimate=limit===undefined||incomplete?undefined:Math.max(0,limit-spent-heldEstimate)
      const reserve=typeof requestReserve==='number' && natural(requestReserve) && requestReserve>0 ? requestReserve : undefined
      return {spent,heldEstimate,limit,remainingSeconds,incomplete,remainingEstimate,low:low===true,
        ...(remainingEstimate!==undefined && reserve!==undefined && {atCurrentReserve:{
          tokensPerRequest:reserve, estimatedRequests:Math.floor(remainingEstimate/reserve),
        }})}
    }
  } catch { /* Losing telemetry must not cancel the turn. */ }
  return {incomplete:true}
}
function readOutputs(get:NonNullable<RunContract['outputs']>) {
  try {
    const outputs=get(),ids=new Set<string>()
    if(!Array.isArray(outputs) || !outputs.length)return {unavailable:true}
    const missing:string[]=[],unknown:string[]=[]
    for(const {id,present} of outputs){
      if(!valid(id)||ids.has(id)||!(present===null || typeof present==='boolean'))return {unavailable:true}
      ids.add(id)
      if(present===false)missing.push(id)
      if(present===null)unknown.push(id)
    }
    return {expected:ids.size,present:ids.size-missing.length-unknown.length,
      missing:missing.slice(0,8),...(unknown.length>0 && {unknown:unknown.slice(0,8)}),
      ...(missing.length>8 && {moreMissing:missing.length-8}),...(unknown.length>8 && {moreUnknown:unknown.length-8})}
  } catch { return {unavailable:true} }
}
type RunSnapshot = {
  teamTokens?:MeterSnapshot
  outputs?:ReturnType<typeof readOutputs>
  delivery?:{unknown:true; lastVerified?:Verified} | {
    working:string|null
    protocol:string
    lastVerified?:Verified
    verified:boolean
    submitted:string|null
  }
}
export class DirectRunFacts {
  private last?:Verified
  readonly diagnostics?:DirectDiagnostics
  constructor(private contract:RunContract) {
    if(contract.diagnostics)this.diagnostics=new DirectDiagnostics(contract.diagnostics)
  }
  feedback(runId:string,agentId?:string){
    const config=this.contract.feedback?.({runId,agentId})
    if(!this.diagnostics)return config
    return {team:!!agentId,...config,extensions:[...(config?.extensions??[]),this.diagnostics.extension(agentId)]}
  }
  private current(){
    try{
      const state=this.contract.delivery?.()
      if(state && valid(state.protocol) && (state.revision===undefined || valid(state.revision)) &&
        (state.submitted===undefined || valid(state.submitted)))
        return {revision:state.revision,protocol:state.protocol,submitted:state.submitted}
    }catch { /* Unknown differs from missing. */ }
  }
  /** Called only by the host after a successful check on a pinned input. */
  verified({revision,protocol}:Verified){
    const current=this.current()
    if(!current || !valid(revision) || current.revision!==revision || current.protocol!==protocol)
      throw Error('Verification is stale')
    this.last={revision,protocol}
  }
  /** Confirm an explicit host selection by read-back. Never writes a file or chooses a winner. */
  confirmSubmission(expected:Verified){
    const current=this.current()
    if(!current || !this.last || current.revision!==expected.revision || current.protocol!==expected.protocol ||
      this.last.revision!==expected.revision || this.last.protocol!==expected.protocol || current.submitted!==expected.revision)
      throw Error('Submitted revision or verification changed')
    return {...this.last}
  }
  meter(agentId?:string){ return this.contract.meter && readMeter(this.contract.meter,agentId) }
  snapshot(lead=true,agentId?:string):RunSnapshot{
    const teamTokens=this.meter(agentId)
    if(!lead || agentId!==undefined)return {teamTokens}
    const summary=this.contract.outputs ? {teamTokens,outputs:readOutputs(this.contract.outputs)} : {teamTokens}
    if(!this.contract.delivery)return summary
    const now=this.current()
    const lastVerified=this.last && {...this.last}
    return {...summary,delivery:now ?
      {working:now.revision??null, protocol:now.protocol, lastVerified,
        verified:!!lastVerified && lastVerified.revision===now.revision && lastVerified.protocol===now.protocol,
        submitted:now.submitted??null} : {unknown:true,lastVerified}}
  }
}
