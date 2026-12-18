// Persisted grants, receipts and effect identities may predate the public tool names.
// Keep the original bytes for the hash of an already approved effect.
const legacyPrefix = 'superagent_'
const historicalTools:Record<string,string> = {
  tools: 'connector_tool_search',
  tool: 'connector_tool_call',
  shell: 'workspace_shell',
  browser: 'browser_control',
  desktop: 'desktop_control',
  job: 'job_control',
  read: 'resource_read',
  artifact: 'artifact_capture',
  artifact_read: 'artifact_open',
  spawn: 'agent_spawn',
  ack: 'message_acknowledge',
  event: 'event_subscription',
  follow: 'thread_follow',
  knowledge: 'knowledge_lookup',
  memory: 'memory_search',
  plan: 'chat_plan_update',
  progress: 'task_progress_update',
  publish: 'draft_pr_publish',
  review: 'pr_review_respond',
  status: 'chat_status_update',
  workflow: 'issue_workflow',
}
const original = Object.fromEntries(Object.entries(historicalTools).map(([key,name])=>[name,legacyPrefix+key]))
export function currentToolName(name:string) {
  if (!name.startsWith(legacyPrefix)) return name
  const key=name.slice(legacyPrefix.length)
  return Object.hasOwn(historicalTools,key) ? historicalTools[key]! : name
}
export function storedToolIdentity(name:string) { return Object.hasOwn(original,name) ? original[name]! : name }
