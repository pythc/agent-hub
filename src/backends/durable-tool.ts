// Pi Durable 3f5ab4750def27ff2a2f0a28451a4ade8b925bbf, harness/tool.ts,
// harness/live.ts and harness/agent.ts. MIT, Copyright 2026 Earendil Inc.
import { Ajv } from 'ajv'
import type { ModelRequest, ToolSpec } from '../model.ts'

export interface ToolIntent {
  replay: 'safe' | 'unsafe'
  arguments: unknown
  restarts: number
}

export function toolIntent(r:ModelRequest, spec:ToolSpec, args:unknown):ToolIntent | undefined {
  if (!r.directTurn || r.toolReplay !== 'pi' || r.ephemeral) return
  return { replay:spec.replay ?? 'unsafe', arguments:structuredClone(args), restarts:0 }
}

// Recovery starts at Pi's execute phase. Only the current activation's bound
// implementation may run. A missing policy on either side always means unsafe.
export async function replayTool(
  r:ModelRequest, call:{name:string;id:string}, intent:ToolIntent, persist:()=>void, signal:AbortSignal,
) {
  if (!r.directTurn || r.toolReplay !== 'pi' || !r.onTool || r.reportOnly || intent.replay !== 'safe') return
  const spec = r.tools?.find(tool => tool.name === call.name)
  if (spec?.replay !== 'safe' || (r.options?.tools && !r.options.tools.includes(call.name))) return
  const args = structuredClone(intent.arguments)
  if (!new Ajv({strict:false}).validate(spec.inputSchema,args)) return
  signal.throwIfAborted()
  if (++intent.restarts >= 5) {
    return {success:false, contentItems:[{type:'inputText' as const,
      text:'Tool '+call.name+' was interrupted 5 times; it is not run again'}]}
  }
  persist()
  r.onProgress?.('backend/tool/' + call.name)
  try {
    const result = await r.onTool(call.name,args,call.id)
    signal.throwIfAborted()
    return result
  } catch (error) {
    signal.throwIfAborted()
    return {success:false,contentItems:[{type:'inputText' as const,text:String(error)}]}
  }
}
