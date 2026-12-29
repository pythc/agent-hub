/** Host observations only. Neither the model nor a tool's prose can certify a revision. */
export type RunMeter = {
  spent: number
  heldEstimate: number
  limit?: number
  remainingSeconds?: number
  incomplete: boolean
  low?: boolean
}
export type RunContract = {
  meter?: () => RunMeter
  // Exact opaque IDs, including the verifier inputs/environment in the protocol revision.
  delivery?: () => { revision?: string; protocol: string; submitted?: string }
}
type Verified = {revision:string; protocol:string}
const natural=(x:number)=>Number.isSafeInteger(x) && x>=0
const valid=(id:string)=>typeof id==='string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(id)
function readMeter(get:NonNullable<RunContract['meter']>) {
  try {
    const {spent,heldEstimate,limit,remainingSeconds,incomplete,low}=get()
    if(natural(spent) && natural(heldEstimate) && (limit===undefined || natural(limit)) &&
        (remainingSeconds===undefined || natural(remainingSeconds)) && typeof incomplete==='boolean')
      return {spent,heldEstimate,limit,remainingSeconds,incomplete,
        remainingEstimate:limit===undefined||incomplete?undefined:Math.max(0,limit-spent-heldEstimate),
        low:low===true}
  } catch { /* Losing telemetry must not cancel the turn. */ }
  return {incomplete:true}
}
export class DirectRunFacts {
  private last?:Verified
  constructor(private contract:RunContract) {}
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
  meter(){ return this.contract.meter && readMeter(this.contract.meter) }
  snapshot(lead=true){
    const teamTokens=this.meter()
    if(!lead || !this.contract.delivery)return {teamTokens}
    const now=this.current()
    const lastVerified=this.last && {...this.last}
    return {teamTokens,delivery:now ?
      {working:now.revision??null, protocol:now.protocol, lastVerified,
        verified:!!lastVerified && lastVerified.revision===now.revision && lastVerified.protocol===now.protocol,
        submitted:now.submitted??null} : {unknown:true,lastVerified}}
  }
}
