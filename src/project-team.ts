import { realpathSync } from 'node:fs'
import { z } from 'zod'
import type { ChatConversation } from './chat.ts'
import type { SourceConfig } from './config.ts'
import type { Store } from './store.ts'
import { spec } from './direct-assistant-tools.ts'
import { stableDigest } from './sources.ts'
import { projectKnowledge, hasPublishedMethods } from './project-knowledge.ts'
import { projectTasks, hasSharedTasks } from './project-tasks.ts'

export type ProjectGrant = { key:string; actor:string; reviewer:boolean; binding:string }

// The board belongs to the configured source, independent of a team template.
// A named assistant needs an explicit invitation too. This does not grant files.
export function projectTeamGrant(source:SourceConfig, chat:ChatConversation):ProjectGrant|undefined {
  const team=source.projectTeam
  if(!team || source.kind!=='local' || !source.enabled || chat.owner!==team.owner ||
     chat.sourceId!==source.id || !team.members.includes(chat.id) || chat.roppoDelivery ||
     chat.archived || chat.deletedAt!==undefined || (!chat.project && !chat.roppoProfile))return
  let root:string
  try{root=realpathSync(source.cwd)}catch{return}
  if(chat.project && chat.project!==root)return
  const key=stableDigest(['project-team',team.owner,source.id,root,team.id])
  const reviewer=team.reviewers.includes(chat.id)
  return {key,actor:chat.id,reviewer,binding:stableDigest([key,chat.id,reviewer])}
}

// One optional entry, with strict per-action validation in the two services.
// No private memories, task bodies or skills are injected during discovery.
const string=z.string().optional(), integer=z.number().int().optional()
const clear=z.string().nullable().optional(), strings=z.array(z.string()).optional()
const input=z.strictObject({
  action:z.enum(['task_create','task_list','task_read','task_update','task_history','task_fork',
    'knowledge_list','knowledge_read','knowledge_propose','knowledge_review','knowledge_revoke',
    'knowledge_history','knowledge_feedback']),
  id:string, revision:integer, offset:integer, limit:z.number().int().positive().optional(), title:string, body:clear,
  requestId:string, parent:clear, assignee:clear, status:clear, links:strings, conflict:string,
  view:string, query:string, kind:string, when:string, exception:string, evidence:strings,
  digest:string, decision:string, reason:string, outcome:string,
})
const memberInput=input.omit({digest:true,decision:true}).extend({
  action:input.shape.action.exclude(['knowledge_review','knowledge_revoke'])
})
const common='Shared project. knowledge_read(query=short literal) opens a unique published method or offers choices. '+
  'knowledge_read(id,revision?) or knowledge_list for cards. task_create(title), task_update(id,revision,top-level fields e.g. status or body), task_fork(id,conflict?). '+
  'knowledge_propose(kind=experience|skill,title,when,body,exception,evidence). '+
  'Feedback after reading: used|helpful|harmful|skipped. Share only project material. '
export const projectTeamTool=spec('project_team',common+
  'List view=published|mine. Pages up to 10 methods or 20 tasks.',memberInput)
const reviewerTool=spec('project_team',common+
  'List view=published|mine|pending. Read exact revision before review(decision=approve|reject) or revoke with id,revision,digest. outcome is only for feedback.',input)

// Empty-state hints are snapshots. Never make them a gate on later reads.
export function projectTeamForTurn(store:Store,grant:ProjectGrant) {
  const tool=grant.reviewer?reviewerTool:projectTeamTool
  const empty=[]
  if(!hasPublishedMethods(store,grant))empty.push('published methods')
  if(!hasSharedTasks(store,grant))empty.push('shared tasks')
  return empty.length ? {...tool,
    description:'At turn start: no '+empty.join(' or ')+'. '+tool.description} : tool
}

export function useProjectTeam(store:Store, scope:ProjectGrant, args:unknown) {
  const command=(scope.reviewer?input:memberInput).parse(args)
  // A requested limit is an upper bound. The page may be smaller, with
  // nextOffset for continuation. Never retry a whole model turn for a big page.
  if(command.limit!==undefined)command.limit=Math.min(command.limit,command.action.startsWith('task_')?20:10)
  return command.action.startsWith('task_')
    ? projectTasks(store,scope,command)
    : projectKnowledge(store,scope,command)
}
