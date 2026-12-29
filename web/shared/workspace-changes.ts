/** Paths here have passed the workspace visibility check. A changed path
 * may still require a full copy in one direction of the comparison. */
export type WorkspaceChange = {
  path: string
  status: 'A' | 'M' | 'D'
  needsDirectory?: true
  intentToAdd?: true
}

export function changeCounts(changes: readonly WorkspaceChange[]) {
  const counts = { A: 0, M: 0, D: 0 }
  for (const change of changes) counts[change.status]++
  return counts
}

export function fullCopyReason(change: WorkspaceChange) {
  if (change.status === 'A' && change.needsDirectory) return 'directory'
  if (change.status === 'D' && change.intentToAdd) return 'intent'
}
