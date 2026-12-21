// Codex 24031ede1f0fd4ba164d9e653d4dc13cace3068e, hooks/src/events/stop.rs,
// hooks/src/engine/output_parser.rs and core/src/session/turn.rs (Apache-2.0).
// The host supplies a trusted callback instead of loading a project command.
import { z } from 'zod'
import type { ModelRequest } from '../model.ts'

interface Input {
  session_id: string
  turn_id: string
  transcript_path: null
  cwd: string
  model: string
  permission_mode: 'default'
  stop_hook_active: boolean
  last_assistant_message: string
}
type StopInput = Input & { hook_event_name:'Stop' }
type ChildInput = Input & { hook_event_name:'SubagentStop'; agent_id:string; agent_type:string; agent_transcript_path:null }
const output = z.object({
  decision:z.literal('block').nullish(), reason:z.string().nullish(),
  continue:z.boolean().optional(), stopReason:z.string().nullish(),
  suppressOutput:z.boolean().optional(), systemMessage:z.string().nullish(),
}).strict()
type Response = z.infer<typeof output> | void
type Handler<T> = (input:T, signal:AbortSignal) => Response | Promise<Response>
// https://code.claude.com/docs/en/hooks#stop-input
// A tool call resets the consecutive continuation count, not stop_hook_active.
export const STOP_HOOK_BLOCK_CAP = 8

export interface StopHooks {
  Stop?: Handler<StopInput>
  SubagentStop?: Handler<ChildInput>
}

export function stopHandler(r:ModelRequest, session:string, turn:string, model:string) {
  if (!r.directTurn || !r.stopHooks) return
  const { Stop, SubagentStop } = r.stopHooks
  const child = r.role === 'subagent'
  if (child ? !SubagentStop : !Stop) return
  return async (text:string, signal:AbortSignal, active:boolean):Promise<{
    event:string;active:boolean;status:string;feedback?:string
  }> => {
    const input:Input = {
      session_id:session, turn_id:turn, transcript_path:null, cwd:r.cwd,
      permission_mode:'default', model, stop_hook_active:active, last_assistant_message:text,
    }
    const event = child ? 'SubagentStop' : 'Stop'
    // Codex's default per-handler timeout. An interrupted turn takes priority.
    const deadline = AbortSignal.any([signal,AbortSignal.timeout(600_000)])
    let aborted: () => void
    const cancel = new Promise<never>((_,reject)=>{
      aborted = () => reject(deadline.reason)
      deadline.addEventListener('abort', aborted, {once:true})
    })
    try {
      deadline.throwIfAborted()
      const value = await Promise.race([cancel, child
        ? SubagentStop!({...input,hook_event_name:'SubagentStop',agent_transcript_path:null,
            agent_id:r.stopAgent?.id ?? r.activity?.agentId ?? r.harnessTask?.taskId ?? session,
            agent_type:r.stopAgent?.type ?? 'subagent'},deadline)
        : Stop!({...input,hook_event_name:'Stop'},deadline)])
      deadline.throwIfAborted()
      const parsed = output.safeParse(value === undefined ? {} : value)
      if (!parsed.success) return {event,active,status:'failed'}
      const decision = parsed.data
      if (decision.continue === false) return {event,active,status:'stopped'}
      if (decision.decision !== 'block') return {event,active,status:'completed'}
      const feedback = decision.reason?.trim()
      if (!feedback) return {event,active,status:'failed'}
      return {event,active,status:'blocked',feedback}
    } catch {
      signal.throwIfAborted()
      return {event,active,status:'failed'}
    } finally {
      deadline.removeEventListener('abort',aborted!)
    }
  }
}
