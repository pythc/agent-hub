import { PeerTeam, peerInput, type PeerLetter } from './peer-team.js'

type InputControl = {
  supportsSteering?:boolean
  steer?(text:string,onRead?:()=>void):Promise<void>
  /** Only an explicitly non-interrupting transport may push peer data. */
  peerNote?(text:string,onRead:()=>void):Promise<void>
}

/** Serializes native delivery and the next-turn fallback for one recipient. */
export class PeerInbox {
  private control?:InputControl
  private pumping?:Promise<void>
  constructor(readonly team:PeerTeam,readonly recipient:string,private readonly authorize:(letter:PeerLetter)=>Promise<void>) {}
  live(control:InputControl){this.control=control;this.notify()}
  notify() {
    if(!this.control?.peerNote || this.pumping)return
    this.pumping=this.pump().finally(()=>{this.pumping=undefined})
    // Delivery is joined at the model boundary. The durable entries survive a failed backend.
    void this.pumping.catch(()=>{})
  }
  private async pump(){
    while(this.control?.peerNote){
      const control=this.control, send=this.control.peerNote, batch=await this.prepare()
      if(!batch.length || this.control!==control)return
      const ids=batch.map(l=>l.id)
      this.team.transition(ids,'queued','entering')
      try {
        await send.call(control,JSON.stringify(peerInput(batch)),()=>this.team.transition(ids,'entering','entered'))
      } catch (cause) {
        if (cause instanceof Error && cause.message === 'This API turn no longer accepts input') {
          this.team.transition(ids,'entering','queued')
          return
        }
        // An unacknowledged native delivery can be ambiguous. Record it for reconciliation.
        this.team.transition(ids,'entering','held')
        return
      }
    }
  }
  /** Pull at an inference boundary. The host acknowledges only after persisting input. */
  async take(){
    const activation=this.team.member(this.recipient)?.activation
    const batch=await this.prepare()
    if(!batch.length || !activation || this.team.member(this.recipient)?.activation!==activation)return
    // No await between claiming and selecting. A concurrent pull or cancellation may have won.
    const pending=new Set(this.team.pending(this.recipient).map(l=>l.id))
    const selected=batch.filter(l=>pending.has(l.id))
    if(!selected.length)return
    const ids=selected.map(l=>l.id)
    this.team.transition(ids,'queued','entering')
    const payload=peerInput(selected)
    return {payload,text:JSON.stringify(payload),ack:()=>this.team.transition(ids,'entering','entered')}
  }
  async prepare(){
    const verified:PeerLetter[]=[]
    for(const l of this.team.pending(this.recipient)){
      try{await this.authorize(l);verified.push(l)}
      catch{this.team.transition([l.id],'queued','held')}
    }
    if(!verified.length)return []
    const pending=new Set(this.team.pending(this.recipient).map(l=>l.id))
    return verified.filter(l=>pending.has(l.id))
  }
  async finish(){this.control=undefined;await this.pumping}
}
