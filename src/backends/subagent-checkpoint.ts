// OpenCode 488a781b434df630e8eaf6674c037289d8849bc8,
// session/compaction-subagents.ts, subagent-completion.ts, runner/to-llm-message.ts.
// MIT, Copyright 2025 opencode. Work rows substitute for sessions and jobs.
import type { WorkItem } from '../work.ts'

export type Entry = {id:string;agent?:string;title?:string;status:'running'|'idle'}
export type Checkpoint = {notice:string;subagents:Entry[]}
const MAX_IDLE = 10
const MAX = 20
const MAX_TITLE_CHARS = 120

type Job = Pick<WorkItem,'id'|'kind'|'assistantId'|'assistantParentId'|'agentId'|'state'|'timelineTitle'|'assistantName'|'createdAt'|'startedAt'|'endedAt'>
const busy = (job:Job) => job.state === 'running' || job.state === 'starting'
const updated = (job:Job) => job.endedAt ?? job.startedAt ?? job.createdAt

/** Rows are newest activation first, scoped to one conversation. */
export function collectSubagents(jobs:Job[],parent?:string) {
  const identities = new Map(jobs.filter(j=>j.kind==='agent').map(j=>[j.id,j.assistantId ?? j.id]))
  const owner = (j:Job) => j.assistantParentId ?? (j.agentId ? identities.get(j.agentId) ?? j.agentId : undefined)
  const agents = new Map<string,Job>()
  for (const job of jobs) {
    if (job.kind !== 'agent') continue
    const id = job.assistantId ?? job.id
    if (!agents.has(id)) agents.set(id,job)
  }
  const working = new Set<string>()
  for (const job of jobs) {
    if (!busy(job)) continue
    let id = job.kind === 'agent' ? job.assistantId ?? job.id : owner(job)
    while (id && !working.has(id)) {
      working.add(id)
      const current = agents.get(id)
      id = current && owner(current)
    }
  }
  const entries:Entry[] = []
  for (const [id,job] of [...agents].sort((a,b)=>updated(b[1])-updated(a[1]))) {
    if (owner(job)!==parent) continue
    const chars = Array.from((job.timelineTitle ?? '').replace(/\s+/g,' ').trim())
    const title = chars.length <= MAX_TITLE_CHARS ? chars.join('') : chars.slice(0,MAX_TITLE_CHARS-1).join('')+'…'
    entries.push({id,...(job.assistantName && {agent:job.assistantName}),...(title && {title}),
      status:working.has(id) ? 'running' : 'idle'})
  }
  const running = entries.filter(e=>e.status==='running')
  const idle = entries.filter(e=>e.status==='idle').slice(0,MAX_IDLE)
  return [...running,...idle].slice(0,MAX)
}

const NOTE = "<subagents> lists this session's direct subagent sessions, with their status when this checkpoint was written; a subagent whose own background work is still going counts as running."

export function formatSubagents(entries:Entry[]) {
  if (!entries.length) return ''
  const lines = entries.map(entry=>{
    const head = '- '+entry.id+' ('+[entry.agent,entry.status].filter(Boolean).join(', ')+')'
    return entry.title ? head+': '+entry.title : head
  })
  return [NOTE,'','<subagents>',...lines,'</subagents>'].join('\n')
}
