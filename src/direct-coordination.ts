import { z } from 'zod'
import { readReportText, type ReportCheckpoint } from '#roppo-harness'
import type { WorkItem } from './work.ts'
import { shortAssistantTitle } from './assistant-timeline.ts'

export const dispatchGuidance =
  'Answer with the evidence you have, or read a single source yourself. Use assistants for independently verifiable parts or when the user requests them. Dispatch independent work in one batch with concrete outcomes and a workspace scope suited to each task. The host returns the batch together or wakes you early for a blocker, conflict or changed dependency. Use wait="background" only when you have other independent work.'

export const reportGuidance =
  'For a key fact, return JSON {"report":"brief answer","evidence":[{"path":"assigned file","quote":"exact short passage"}]}. If the parent needs to act before siblings finish, add "attention":"blocked", "conflict", or "dependency". Otherwise omit attention. For a long report you may include highlight, one exact quote from report (up to 180 characters). Plain text is also accepted.'

const envelope = z.object({
  report: z.string().trim().min(1),
  highlight: z.string().trim().min(1).optional(),
  attention: z.enum(['blocked', 'conflict', 'dependency']).optional(),
  evidence: z.array(z.object({ path: z.string(), quote: z.string().min(1).max(240) }).strict()).max(4).optional(),
}).strict()

export interface AssistantEvidence { path: string; revision: string; quote: string }
export interface AssistantReport {
  outcome?: import('#roppo-harness').Outcome
  report: string
  highlight?: string
  partialRecovery?: true
  sourceReports?: string[]
  attention?: 'blocked' | 'conflict' | 'dependency'
  evidence?: AssistantEvidence[]
}

// Never join discontiguous text. A quote is a navigation aid, not a verified
// conclusion. Recheck it against the authorized (possibly checkpointed) text.
function reportLocators(report:string, head:string, reader:'job_control'|'resource_read', highlight?:string) {
  const end=report.trimEnd()
  const last=end.lastIndexOf('\n')
  let remaining=180
  const take=(kind:'childQuote'|'lastLine',text:string,index:number)=>{
    if(!text || index<head.length || head.includes(text) || text.length>2*remaining) return
    const size=Array.from(text).length
    if(size>remaining)return
    remaining-=size
    const offset=reader==='resource_read'?index:Array.from(report.slice(0,index)).length
    return {kind,offset,text}
  }
  const quote=highlight ? take('childQuote',highlight,report.indexOf(highlight)) : undefined
  const tail=last<0 ? '' : end.slice(last+1).trim()
  const start=end.length-tail.length
  const line=quote && report.indexOf(quote.text)+quote.text.length>start
    ? undefined : take('lastLine',tail,start)
  const excerpt=quote ?? line
  return {...(excerpt && {excerpt}),...(quote && line && {lastLine:line})}
}

// Lossless alternative to a partial wake preview. Line numbers refer to
// the displayed text (1-based). Splitting on LF preserves CR and final LF.
// Never fold non-adjacent entries or let a different line disappear.
export function foldedReport(report: string) {
  if (report.length > 256_000 || !report.includes('\n')) return
  const lines: string[] = []
  const repeatedLines: { shownLine: number; totalCopies: number }[] = []
  let length = 0
  for (const line of report.split('\n')) {
    if (line === lines.at(-1)) {
      const previous = repeatedLines.at(-1)
      if (previous && previous.shownLine === lines.length) previous.totalCopies++
      else {
        if (repeatedLines.length === 8) return
        repeatedLines.push({ shownLine: lines.length, totalCopies: 2 })
      }
    } else {
      length += line.length + 1
      if (length > 800) return
      lines.push(line)
    }
  }
  if (!repeatedLines.length) return
  return { report: lines.join('\n'), repeatedLines, reportComplete: true as const }
}

/** Offsets refer to the same authorized text used by the corresponding reader.
 * job_control counts Unicode code points, resource_read counts UTF-16 units. */
export function reportPreview(report: string, reader?: 'job_control' | 'resource_read', checkpoint?: ReportCheckpoint, wake?: {id:string;highlight?:string}) {
  const head = readReportText(report, 0, 400)
  const sections: { title: string; offset: number }[] = []
  const utf16 = reader === 'resource_read'
  if (reader && head.nextOffset !== null) {
    let start = 0
    let offset = 0
    for (const match of report.matchAll(/^(?:#{1,4}[ \t]+(.+)|\[Saved checkpoint (\d+)\])$/gm)) {
      if (match.index < head.text.length) continue
      offset += utf16 ? match.index - start : Array.from(report.slice(start, match.index)).length
      start = match.index
      const title = match[1]?.trim() || 'Checkpoint ' + match[2]
      sections.push({ title: readReportText(title, 0, 64).text, offset })
      if (sections.length === 6) break
    }
  }
  const locators=wake && reader && head.nextOffset!==null ? reportLocators(report,head.text,reader,wake.highlight) : {}
  const sources = checkpoint?.sources?.filter(source => !head.text.includes(source)).slice(0, 2)
  const unresolved = checkpoint?.unresolved && !head.text.includes(checkpoint.unresolved)
    ? readReportText(checkpoint.unresolved, 0, 180).text : undefined
  return {
    report: head.text,
    ...locators,
    ...(wake && reader==='job_control' && head.nextOffset!==null &&
      {readReport:{tool:reader,arguments:{action:'report',id:wake.id,offset:head.nextOffset,limit:2048}}}),
    partial: true,
    reportCharacters: utf16 ? report.length : head.characters,
    nextReportOffset: utf16 && head.nextOffset !== null ? head.text.length : head.nextOffset,
    ...(sections.length && { sections }),
    ...(sources?.length || unresolved ? { lastCheckpoint: { sources, unresolved } } : {}),
  }
}

export function savedReportsText(reports: readonly { title: string; report: string }[], chinese: boolean) {
  const heading = chinese ? '部分结果' : 'Partial results'
  const notice = chinese
    ? '执行中断，以下是已保存的报告和阶段记录。最终汇总和其余核查尚未完成。'
    : 'Execution was interrupted. The saved reports and interim findings follow. Final synthesis and remaining checks are pending.'
  return '## ' + heading + '\n\n' + notice + '\n\n' +
    reports.map(({ title, report }) => '### ' + title + '\n\n' + report).join('\n\n')
}

/** Only the host supplies revisions. A quoted passage must occur in the assigned snapshot. */
export function assistantReport(text: string, files: readonly { path: string; revision: string; text: string }[]): AssistantReport {
  const raw = text.trim().replace(/^`{3}(?:json)?\s*([\s\S]*?)\s*`{3}$/iu, '$1')
  if (!raw.startsWith('{')) return { report: text }
  let value: unknown
  try { value = JSON.parse(raw) } catch { return { report: text } }
  const parsed = envelope.safeParse(value)
  if (!parsed.success || (!parsed.data.attention && !parsed.data.evidence && !parsed.data.highlight)) return { report: text }
  const { report, attention, highlight } = parsed.data
  const evidence: AssistantEvidence[] = []
  for (const { path, quote } of parsed.data.evidence ?? []) {
    const file = files.find(f => f.path === path)
    if (file && file.revision !== 'new' && quote.trim() && file.text.includes(quote))
      evidence.push({ path, revision: file.revision, quote })
  }
  return { report, ...(highlight && Array.from(highlight).length<=180 && report.includes(highlight) && {highlight}), ...(attention && { attention }), ...(evidence.length && { evidence }) }
}

/** Called for terminal jobs only. Exceptions change when the parent wakes, never its grants. */
export function needsParent(item: Pick<WorkItem, 'state' | 'result'>) {
  if (item.state !== 'completed') return true
  const result = item.result
  return !!result && typeof result === 'object' && 'attention' in result &&
    (result.attention === 'blocked' || result.attention === 'conflict' || result.attention === 'dependency')
}

// Parent-provided metadata only. Never infer a source from a child's answer,
// attachment, or position in a completion batch.
export function assignmentSource(job: Pick<WorkItem, 'assistantName' | 'timelineTitle'>, task: string, key?: string) {
  const name = job.assistantName
  const title = job.timelineTitle
  const label = title || (!name && !key ? shortAssistantTitle(task, 80) : undefined)
  return {
    ...(name && { name }),
    ...(key && { key }),
    ...(label && { task: label }),
  }
}

export const consumeReports =
  "Use sufficient evidence directly. Paging the same child report adds missing text, not independent verification. Check material gaps or conflicts as needed."

// Reading the same report is not verification of an actual change.
export function completionGuidance(completed: readonly {result?: unknown}[]) {
  if (!completed.length) return 'Complete the request.'
  const edits = completed.some(({result}) => result && typeof result === 'object' && (
    ('workspace' in result && result.workspace) ||
    ('proposedEdits' in result && Array.isArray(result.proposedEdits) && result.proposedEdits.length) ||
    ('proposedEditCount' in result && typeof result.proposedEditCount === 'number' && result.proposedEditCount > 0)
  ))
  return edits ? consumeReports + ' Verify changes and complete the request.' : consumeReports
}

// Only compact the model's wake input. Other callers (job_control, delegate
// receipts) keep the complete output paging contract.
export function wakeReceipt<T extends {
  output?: string
  outputCharacters?: number
  outputOffset?: number
  nextOffset?: number | null
}>(receipt: T) {
  const { output, outputCharacters, outputOffset, nextOffset, ...rest } = receipt
  if (output === '' && outputCharacters === 0 && outputOffset === 0 && nextOffset === null) return rest
  return receipt
}

export function isAssistantResult(result: unknown): result is AssistantReport & { proposedEdits: unknown[]; artifacts?: { id: string; path: string }[] } {
  return !!result && typeof result === 'object' && 'report' in result && typeof result.report === 'string'
    && 'proposedEdits' in result && Array.isArray(result.proposedEdits)
}
