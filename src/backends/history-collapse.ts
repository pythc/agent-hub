import {
  calculateHistoryByteSize,
  collapseOlderFunctionResponses,
  COLLAPSE_HISTORY_BYTE_THRESHOLD,
  COLLAPSE_MIN_RECLAIMABLE_BYTES,
  type Content,
  type Part,
} from './gemini-collapse.ts'
import { toolMessageId } from './web-history.ts'

// Map provider-native receipts into Gemini's tool-response turns. Keep IDs,
// signatures, call arguments, non-tool messages and canonical evidence intact.
const equivalents = new Map([
  ['direct_read', 'read_file'], ['direct_search', 'grep'], ['resource_read', 'read_mcp_resource'],
])

type Block = { type: string; text?: string; image_url?: string; source?: {data?: string} }
type Receipt = { id: string; output: string | Block[]; name: string }
type Entry = { role: string; parts: Part[] }
const data = (value: string) => {
  // Keep structured tool output valid when a string field is collapsed.
  if (/^\s*[\[{]/u.test(value)) {
    try {
      const parsed = JSON.parse(value)
      // JSON.parse rounds long integer IDs and discards duplicate keys. Treat
      // such payloads as opaque text instead of silently changing evidence.
      if (JSON.stringify(parsed) === value) return parsed
    } catch {}
  }
  return value
}
function partFor({ name, output }: Receipt): Part {
  const blocks = typeof output === 'string' ? [{type:'text', text:output}] : output
  const texts = blocks.flatMap(block => typeof block.text === 'string' ? [data(block.text)] : [])
  const images = blocks.flatMap(block => {
    const bytes = block.image_url ?? block.source?.data
    return bytes ? [{inlineData: {data:bytes}}] : []
  })
  return { functionResponse: {
    name: equivalents.get(name) ?? name,
    response: { output: texts },
    ...(images.length && { parts: images }),
  } }
}
function restore(output: Receipt['output'], part: Part) {
  const fields = part.functionResponse!.response!.output as unknown[]
  let index = 0
  const text = () => {
    const item = fields[index++]
    return typeof item === 'string' ? item : JSON.stringify(item)
  }
  if (typeof output === 'string') return text()
  const kept = output.filter(block => typeof block.text === 'string')
  return kept.length ? kept.map(block => ({ ...block, text:text() })) :
    [{type:output[0]?.type === 'input_image' ? 'input_text' : 'text', text:'[Binary content omitted from previous turn to conserve memory]'}]
}

export function collapseToolHistory(messages: any[], prior: readonly string[] = []) {
  try {
    return projectHistory(messages, prior)
  } catch (error) {
    // Recursion through deeply nested JSON may exhaust the stack. Leave the
    // original history to the existing context budget in that case.
    if (!(error instanceof RangeError)) throw error
    return {messages, ids:[...prior], changed:false}
  }
}

function projectHistory(messages: any[], prior: readonly string[]) {
  const names = new Map<string, string>()
  const folded = new Set(prior)
  const history: Entry[] = []
  const links = new Map<Part, Receipt>()
  const replacements = new Map<string, Receipt['output']>()
  let group: Entry | undefined
  const append = (id: string, output: Receipt['output']) => {
    if (!group) {
      group = { role:'user', parts:[] }
      history.push(group)
    }
    const row = { id, output, name:names.get(id) ?? '' }
    let part = partFor(row)
    if (folded.has(id)) {
      // Reconstruct the previously collapsed view, never replace the originals.
      const old: Content[] = [{ role:'user', parts:[{functionResponse:{...part.functionResponse, name:''}}] }]
      const compact = collapseOlderFunctionResponses(old, { protectedTurns:0 })[0]!.parts![0]!
      part = { functionResponse:{ ...compact.functionResponse, name:part.functionResponse!.name } }
      replacements.set(id, restore(output, part))
    }
    group.parts.push(part)
    links.set(part, row)
  }
  for (const m of messages) {
    if (m.type === 'function_call') names.set(m.call_id, m.name)
    if (m.role === 'assistant') {
      for (const c of m.calls ?? []) names.set(c.id, c.name)
      for (const c of m.tool_calls ?? []) names.set(c.id, c.function.name)
      if (Array.isArray(m.content)) for (const c of m.content) if (c.type === 'tool_use') names.set(c.id,c.name)
    }
    if (m.type === 'function_call_output') append(m.call_id, m.output)
    else if (m.role === 'tool' && toolMessageId(m)) append(toolMessageId(m)!, m.content)
    else if (m.role === 'user' && Array.isArray(m.content) && m.content.some((p:any)=>p.type === 'tool_result')) {
      group = undefined
      for (const block of m.content) if (block.type === 'tool_result') append(block.tool_use_id,block.content)
      group = undefined
    } else {
      group = undefined
      const parts = typeof m.content === 'string' ? [{text:m.content}] :
        Array.isArray(m.content) ? m.content.filter((p:Block)=>typeof p.text === 'string') : []
      history.push({role:m.role ?? 'model', parts})
    }
  }
  // Gemini CLI core/client.ts tryMaskToolOutputs, no preceding masking pass.
  if (calculateHistoryByteSize(history) >= COLLAPSE_HISTORY_BYTE_THRESHOLD) {
    const compact = collapseOlderFunctionResponses(history, {minReclaimableBytes:COLLAPSE_MIN_RECLAIMABLE_BYTES})
    compact.forEach((turn,i) => {
      if (turn === history[i]) return
      turn.parts?.forEach((part,j) => {
        const original = history[i]!.parts[j]!
        const row = links.get(original)
        if (!row || part === original) return
        folded.add(row.id)
        replacements.set(row.id, restore(row.output,part))
      })
    })
  }
  const projected = replacements.size ? messages.map(m => {
    if (m.type === 'function_call_output' && replacements.has(m.call_id))
      return {...m,output:replacements.get(m.call_id)}
    if (m.role === 'tool' && replacements.has(toolMessageId(m)!))
      return {...m,content:replacements.get(toolMessageId(m)!)}
    if (m.role === 'user' && Array.isArray(m.content) && m.content.some((p:any)=>p.type==='tool_result' && replacements.has(p.tool_use_id)))
      return {...m,content:m.content.map((p:any)=>p.type==='tool_result' && replacements.has(p.tool_use_id)
        ? {...p,content:replacements.get(p.tool_use_id)} : p)}
    return m
  }) : messages
  return { messages:projected, ids:[...folded], changed:folded.size>prior.length }
}
