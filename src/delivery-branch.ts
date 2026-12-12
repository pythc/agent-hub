import {createHash} from 'node:crypto'
import type {Config} from './config.ts'
import type {Store} from './store.ts'

type BranchStore = Pick<Store, 'get'>
export const branchKey = 'managed-work-branch'
export const defaultBranchPrefix = 'roppo/'
const previousPrefix = 'superagent/'
export const managedBranch = (id: string, prefix = defaultBranchPrefix) =>
  prefix + createHash('sha256').update(id).digest('hex').slice(0, 20)

// Bind the namespace when the task is created. A preference change must never
// authorize an existing task to publish another task's feature branch.
export function taskBranch(store: BranchStore, id: string) {
  return store.get<string>(branchKey, id) ?? managedBranch(id)
}
// Pre-pinning tasks have one deterministic branch name per naming generation.
// Never match a different task by prefix alone, even while replaying an old PR.
export function matchesTaskBranch(store: BranchStore, id: string, branch: unknown) {
  if (typeof branch !== 'string') return false
  if (branch.startsWith(previousPrefix))
    return branch === (store.get<string>(branchKey, id) ?? managedBranch(id, previousPrefix))
  return branch === taskBranch(store, id)
}

// The host checks ownership. The transport also rejects arbitrary branch names.
export function isDeliveryBranch(branch: string) {
  return /^[a-z][a-z0-9_-]{0,31}\/[a-f0-9]{20}$/.test(branch) ||
    ([defaultBranchPrefix, previousPrefix].some(prefix => branch.startsWith(prefix)) && /^[a-z]+\/[a-z0-9-]+$/.test(branch))
}

export function canPublishBranch(store: BranchStore, id: string, branch: string, policy: Config['delivery']) {
  if ((policy?.protectedBranches ?? []).some(rule =>
    rule.endsWith('*') ? branch.startsWith(rule.slice(0, -1)) : branch === rule)) return false
  return matchesTaskBranch(store, id, branch)
}
export function commitSubject(title: string, style?: Config['delivery']['commitStyle']) {
  if (!style || style === 'plain') return title
  const line = title.split(/[\r\n]/, 1)[0]!.trim()
  if (style === 'chinese') return '更新：' + line
  return /^[a-z]+(?:\([^)]+\))?!?: /.test(line) ? line : 'chore: ' + line
}
