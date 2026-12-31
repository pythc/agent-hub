import { contributionSummary, type Contribution } from '#roppo-harness'
import type { Store } from './store.ts'
import type { UsageRecord } from './usage-ledger.ts'

/** Only usage for the caller's already authorized direct children. Partial usage stays unknown. */
export function directContributions(store: Store, runId: string, authorized: ReadonlyMap<string, Contribution>) {
  const children = new Map(Array.from(authorized, ([id, row]) => [id, { ...row }]))
  const records = store.db
    .prepare(
      "SELECT body FROM records WHERE kind='model-usage' AND json_extract(body,'$.triggerId')=? " +
        "AND json_extract(body,'$.agentId') IN (SELECT value FROM json_each(?))",
    )
    .all(runId, JSON.stringify([...children.keys()]))
  const unknown = new Set<string>()
  for (const record of records) {
    const usage: UsageRecord = JSON.parse(String(record.body))
    const id = usage.agentId
    if (!id) continue
    const child = children.get(id)
    if (!child) continue
    if (
      usage.state !== 'completed' ||
      !Object.keys(usage.steps ?? {}).length ||
      Object.values(usage.attempts ?? {}).some((s) => s !== 'completed')
    )
      unknown.add(id)
    for (const step of Object.values(usage.steps ?? {})) {
      if (step.totalTokens === undefined) unknown.add(id)
      else child.tokens = (child.tokens ?? 0) + step.totalTokens
    }
  }
  for (const id of unknown) delete children.get(id)!.tokens
  return contributionSummary([...children.values()])
}
