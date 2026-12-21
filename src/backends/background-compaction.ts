// OpenCode 488a781b434df630e8eaf6674c037289d8849bc8, session/compaction.ts
// precompute/startSummary/usePrecomputed. MIT, Copyright (c) 2025 opencode.
// Session ownership, version checks and cancellation follow Codex 24031ede,
// core/src/session/async_compaction.rs (Apache-2.0).
import { createHash } from 'node:crypto'
import { buildPrompt, checkpointText, estimate, filled, NUDGE, recentText, unmeasured } from './opencode-summary.ts'

const RESERVE_MIN = 16_000
const RESERVE_SHARE = 0.15
const PRECOMPUTE_LEAD = 60_000
const CACHE_LIFETIME = 5 * 60_000
const CACHE_MARGIN = 30_000
const PRECOMPUTED_TAIL_SHARE = 0.4
const PRECOMPUTE_MAX_FAILURES = 2

export function calculateCeiling(window:number) {
  if (window <= 0) return Number.POSITIVE_INFINITY
  return window - Math.max(Math.floor(window * RESERVE_SHARE), window >= 2 * RESERVE_MIN ? RESERVE_MIN : 0)
}
export function precomputeThreshold(ceiling:number,cycleStart:number) {
  return ceiling - Math.min(PRECOMPUTE_LEAD, (ceiling - cycleStart) / 2)
}

// OpenCode fitOutput + SessionModelRequest.outputLimit, for a measured
// prefix with only the appended summary instructions left to estimate.
export function summaryOutputLimit(current:number,window:number,input:number,prompts:string[]) {
  const added=prompts.reduce((sum,prompt)=>sum+estimate(prompt),0)
  const room=(size:number)=>Math.min(256_000, Math.max(1_024,window-input-size))
  return Math.min(current,Math.max(room(Math.ceil(added*1.15)),Math.min(32_000,room(added))))
}

interface Anchor {
  input:number
  start:number
  end:number
  created:number
  measured:number
  cycleStart:number
  version:string
  binding:string
}
interface Checkpoint {
  binding:string
  through:number
  version:string
  text:string
}
export interface SummaryHistory {
  id:string
  messages:any[]
  measurement?:Anchor
  summary?:Checkpoint
}
interface Candidate {
  anchor:Anchor
  controller:AbortController
  result:Promise<string|undefined>
  failures:number
  failed:boolean
  pending:boolean
}
export type SendSummary = (prompts:string[], signal:AbortSignal) => Promise<string>
type Session = {
  history:SummaryHistory
  binding:string
  window:number
  // Keep the current user turn outside the historical checkpoint on resume.
  through?:number
  jobs?:()=>string
  send:SendSummary
}

// A persisted wire array has no message IDs. Hash only the immutable portion
// through the measured response, so later appends remain valid.
export function prefixVersion(messages:unknown[],end:number) {
  return createHash('sha256').update(JSON.stringify(messages.slice(0,end))).digest('hex')
}
export function measure(history:SummaryHistory,binding:string,start:number,created:number,input:number,output:number) {
  const end = history.messages.length
  const prior = history.measurement
  history.measurement = {
    input,start,end,created,binding,measured:input+output,
    cycleStart:prior?.binding===binding ? prior.cycleStart : input,
    version:prefixVersion(history.messages,end),
  }
}
function matches(history:SummaryHistory,binding:string,anchor:Anchor) {
  return anchor.binding===binding && anchor.start >= (history.summary?.through ?? 0) &&
    anchor.end<=history.messages.length && anchor.version===prefixVersion(history.messages,anchor.end)
}

async function summarize(send:SendSummary,update:boolean,jobs:boolean,signal:AbortSignal) {
  const prompt=buildPrompt(update,false,jobs)
  const first=await send([prompt],signal)
  signal.throwIfAborted()
  if (filled(first)) return first
  const second=await send([prompt,NUDGE],signal)
  signal.throwIfAborted()
  return filled(second)?second:undefined
}

export class BackgroundCompactions {
  private held=new Map<string,Candidate>()
  private tasks=new Set<Promise<unknown>>()
  private closed=false

  discard(id:string) {
    const old=this.held.get(id)
    this.held.delete(id)
    old?.controller.abort()
  }
  async waitForIdle() { await Promise.allSettled([...this.tasks]) }
  async close() {
    this.closed=true
    for(const id of this.held.keys()) this.discard(id)
    await this.waitForIdle()
  }
  precompute({history,binding,window,send,jobs}:Session) {
    const anchor=history.measurement
    if(this.closed || !anchor || anchor.start<=0 || !window) return
    const ceiling=calculateCeiling(window)
    const size=anchor.measured+unmeasured(history.messages.slice(anchor.end))
    if(size<precomputeThreshold(ceiling,anchor.cycleStart)) return
    const old=this.held.get(history.id)
    const failures=old?.failures ?? 0
    if(old) {
      if(matches(history,binding,old.anchor)) {
        if(!old.failed && estimate(recentText(history.messages.slice(old.anchor.start)))<=Math.floor(ceiling*PRECOMPUTED_TAIL_SHARE)) return
        if(old.anchor.version===anchor.version || failures>=PRECOMPUTE_MAX_FAILURES) return
      }
      this.discard(history.id)
    }
    if(!matches(history,binding,anchor) || Date.now()-anchor.created>CACHE_LIFETIME-CACHE_MARGIN) return
    const controller=new AbortController()
    const candidate:Candidate={
      controller,failures,failed:false,pending:true,anchor,
      result:summarize(send,!!history.summary,!!jobs,controller.signal)
        .catch(()=>undefined).then(value=>{
          candidate.pending=false
          if(!value) {candidate.failed=true;candidate.failures++}
          return value
        }),
    }
    this.held.set(history.id,candidate)
    this.tasks.add(candidate.result)
    void candidate.result.then(()=>this.tasks.delete(candidate.result))
  }

  async beforeStep(session:Session,signal:AbortSignal,waiting:()=>void) {
    const {history,binding,window}=session
    const latest=history.measurement
    if(this.closed || !latest || !window) return
    if(!matches(history,binding,latest)) {
      this.discard(history.id)
      delete history.measurement
      return
    }
    const ceiling=calculateCeiling(window)
    if(latest.measured+unmeasured(history.messages.slice(latest.end))<ceiling) {
      this.precompute(session)
      return
    }
    const held=this.held.get(history.id)
    if(!held) return
    const valid=()=>this.held.get(history.id)===held && matches(history,binding,held.anchor) &&
      estimate(recentText(history.messages.slice(held.anchor.start)))<=Math.floor(ceiling*PRECOMPUTED_TAIL_SHARE)
    if(!valid()) {this.discard(history.id);return}
    const cancel=()=>held.controller.abort()
    signal.throwIfAborted()
    signal.addEventListener('abort',cancel,{once:true})
    try {
      const pending=held.pending
      const start=Date.now()
      waiting()
      const summary=await held.result
      signal.throwIfAborted()
      if(!summary || held.controller.signal.aborted || !valid()) return
      const through=session.through ?? history.messages.length
      if(through<held.anchor.end || through>history.messages.length) return
      const text=checkpointText(summary,recentText(history.messages.slice(held.anchor.start,through)),session.jobs?.() ?? '')
      return {checkpoint:{text,through,binding,version:prefixVersion(history.messages,through)},pending,waitMs:Date.now()-start}
    } finally {
      signal.removeEventListener('abort',cancel)
      if(this.held.get(history.id)===held) this.held.delete(history.id)
    }
  }
}
