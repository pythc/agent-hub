import { resultIds, type EvidenceEffect } from './web-history.ts'

type History = {
  messages: any[]
  effects: Record<string,EvidenceEffect>
  turns: { wireStart?: number; responseStarts?: number[] }[]
}
type Page = {
  callId: string
  raw: string
  value: {id:string;state:string;result:Record<string,unknown>}
  job: string
  action: 'report' | 'read'
  start: number
  size: number
  text: string
  separator: string
}

function visible(message:any, id:string, raw:string) {
  if (message.role === 'tool') return message.content === raw
  const content = message.type === 'function_call_output' ? message.output :
    message.content?.find((part:any)=>part.type === 'tool_result' && part.tool_use_id === id)?.content
  return content === raw || (Array.isArray(content) && content.length === 1 && content[0]?.text === raw)
}

function parse(value:string) {
  try { return JSON.parse(value) } catch { return undefined }
}

// Only the direct, completed, single-text tool contract. The retained effect
// (never an ID or instruction embedded in a report) establishes provenance.
function pageFor(callId:string, effect?: EvidenceEffect): Page | undefined {
  const call = effect?.call
  const result = effect?.result
  if (call?.name !== 'job_control' || call.id !== callId || !result?.success || result.contentItems.length !== 1) return
  const item = result.contentItems[0]!
  const raw = item.text
  if (item.type !== 'inputText' || !raw || raw.length < 320 || raw.length > 64 * 1024) return
  const args = parse(call.arguments)
  if (typeof args?.id !== 'string' || !args.id || !['report','read'].includes(args.action)) return
  const value = parse(raw)
  const page = value?.result
  if (value?.state !== 'completed' || value.id !== args.id || typeof page?.text !== 'string' ||
      'historical' in page || 'encodedText' in page ||
      (args.action === 'read' ? page.format !== 'json' : page.format !== undefined) ||
      !Number.isSafeInteger(page.offset) || page.offset < 0 ||
      !Number.isSafeInteger(page.characters) || page.characters < page.offset ||
      JSON.stringify(value) !== raw) return
  return {callId, raw, value, job:args.id, action:args.action, start:page.offset, size:page.characters,
    text:page.text, separator:args.action === 'report' ? '\n' : '\\n'}
}

// Store one copy of each run, including empty lines and any CRs. A JSON
// page has literal backslash-n separators and may begin or end mid-string.
function runs(page: Page) {
  const lines: string[] = []
  const repeated: {line:number; copies:number}[] = []
  for (const line of page.text.split(page.separator)) {
    if (line !== lines.at(-1)) {
      lines.push(line)
      continue
    }
    const last = repeated.at(-1)
    if (last?.line === lines.length) last.copies++
    else {
      if (repeated.length === 16) return
      repeated.push({line:lines.length,copies:2})
    }
  }
  if (!repeated.length) return
  return {text:lines.join(page.separator),separator:page.separator,repeatedLines1Based:repeated}
}

// Reference a later, still verbatim page only after comparing the actual
// overlapping code points. Never infer equality from job ID or length.
function shared(page: Page, later: Page) {
  if (page.action !== 'report' || later.action !== 'report' || page.size !== later.size) return
  const left = Array.from(page.text), right = Array.from(later.text)
  const start = Math.max(page.start,later.start)
  const end = Math.min(page.start+left.length,later.start+right.length)
  if (end <= start || end > page.size) return
  if (left.slice(start-page.start,end-page.start).join('') !== right.slice(start-later.start,end-later.start).join('')) return
  return {before:left.slice(0,start-page.start).join(''),sameTextAs:{callId:later.callId,
    offset:start-later.start,codePoints:end-start},after:left.slice(end-page.start).join('')}
}

function compact(page:Page, later?:Page) {
  const {value} = page
  const metadata = {...value.result}
  delete metadata.text
  const receipt = {callId:page.callId,bytes:Buffer.byteLength(page.raw),recall:'backend_recall'}
  const candidates: string[] = []
  if (later?.raw === page.raw && later.action === page.action)
    candidates.push(JSON.stringify({id:page.job,state:value.state,historical:receipt,sameResultAs:later.callId}))
  const overlap = later && shared(page,later)
  for (const encoded of [overlap,runs(page)]) {
    if (encoded) candidates.push(JSON.stringify({...value,result:{...metadata,historical:receipt,encodedText:encoded}}))
  }
  const best = candidates.sort((a,b)=>Buffer.byteLength(a)-Buffer.byteLength(b))[0]
  // A reference still has JSON and tokenizer overhead. Skip marginal gains.
  if (best && Buffer.byteLength(best)+192 <= receipt.bytes) return best
}

// Produce wire-only replacements. responseStarts, not individual outputs,
// delimit parallel batches. Keep the newest batch intact, and never use a
// compacted result as the target of another reference.
export function reportHistory(history:History, inlineBytes:number) {
  const replacements = new Map<string,{raw:string; text:string}>()
  for (const [i,turn] of history.turns.entries()) {
    const starts = turn.responseStarts
    const origin = turn.wireStart
    const end = i+1 === history.turns.length ? history.messages.length : history.turns[i+1]?.wireStart
    if (!starts || starts.length < 2 || origin === undefined || !Number.isSafeInteger(origin) || origin < 0 ||
        end === undefined || !Number.isSafeInteger(end) || end > history.messages.length ||
        !starts.every((v,j)=>Number.isSafeInteger(v) && v >= origin && v < end && (!j || v > starts[j-1]!))) continue
    const later = new Map<string,Page>()
    // When the next inference reports a warm prefix, avoid rewriting the
    // batch it just consumed. Read the persisted observation at that boundary.
    let warm = false
    for (let j=starts.length-1;j>=0;j--) {
      const originals:Page[] = []
      let cached = false
      for (let k=starts[j]!; k<(starts[j+1] ?? end);k++) {
        const message = history.messages[k]
        for (const id of resultIds(message)) {
          const effect = history.effects[id]
          cached ||= !!effect?.prefixCached
          const page = pageFor(id,effect)
          if (!page || Buffer.byteLength(page.raw)>inlineBytes || !visible(message,id,page.raw)) continue
          const keep = j === starts.length-1 || warm || effect?.prefixCached
          const text = keep ? undefined : compact(page,later.get(page.job))
          if (text) replacements.set(id,{raw:page.raw,text})
          else originals.push(page)
        }
      }
      for (const page of originals) later.set(page.job,page)
      warm = cached
    }
  }
  return replacements
}
