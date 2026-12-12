import {createHash} from 'node:crypto'
import type {Config} from './config.ts'
import type {Store} from './store.ts'

type BranchStore = Pick<Store, 'get'>
export const branchKey = 'managed-work-branch'
export const managedBranch = (id: string, prefix = 'superagent/') =>
  prefix + createHash('sha256').update(id).digest('hex').slice(0, 20)

// Bind the namespace when the task is created. A preference change must never
// authorize an existing task to publish another task's feature branch.
export function taskBranch(store: BranchStore, id: string) {
  return store.get<string>(branchKey, id) ?? managedBranch(id)
}
export function canPublishBranch(store: BranchStore, id: string, branch: string, policy: Config['delivery']) {
  if ((policy?.protectedBranches ?? []).some(rule =>
    rule.endsWith('*') ? branch.startsWith(rule.slice(0, -1)) : branch === rule)) return false
  const pinned = store.get<string>(branchKey, id)
  return pinned ? pinned === branch : /^superagent\/[a-z0-9-]+$/.test(branch)
}
export function commitSubject(title: string, style?: Config['delivery']['commitStyle']) {
  if (!style || style === 'plain') return title
  const line = title.split(/[\r\n]/, 1)[0]!.trim()
  if (style === 'chinese') return '更新：' + line
  return /^[a-z]+(?:\([^)]+\))?!?: /.test(line) ? line : 'chore: ' + line
}
