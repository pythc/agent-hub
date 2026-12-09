import { ToolNotExecutedError } from '#roppo-harness'
import type { ConnectorAccess } from '../direct-mcp.ts'
import type { Store } from '../store.ts'
import { stableDigest } from '../sources.ts'

type Evidence = { conversationId: string; threadId?: string; proofs: ConnectorAccess[]; overflow?: boolean }
const kind = 'direct-app-context'
const maxProofs = 32

/** Backend threads retain model-visible tool results even when the next turn has fewer grants. */
export class AppThreadEvidence {
  private row?: Evidence
  private detached = false
  constructor(private readonly store: Store) {}
  async resume(
    conversationId: string,
    threadId: string | undefined,
    verify: (proof: ConnectorAccess) => Promise<void>,
    legacyGitHub = false,
  ) {
    const old = this.store.get<Evidence>(kind, conversationId)
    this.row = { conversationId, threadId, proofs: [] }
    if (!threadId) return true
    if (!old) return !legacyGitHub
    if (!await this.check(old, threadId, verify)) return false
    this.row = old
    return true
  }
  async resumeDetached(threadId: string, verify: (proof: ConnectorAccess) => Promise<void>) {
    if (!this.row || !await this.check(this.row, threadId, verify)) return false
    this.detached = true
    return true
  }
  private async check(row: Evidence, threadId: string, verify: (proof: ConnectorAccess) => Promise<void>) {
    if (row.threadId !== threadId || row.overflow) return false
    try {
      for (let offset = 0; offset < row.proofs.length; offset += 4)
        await Promise.all(row.proofs.slice(offset, offset + 4).map(verify))
      return true
    } catch {
      return false
    }
  }
  /** A generated task or file proposal may carry any connector text the parent has seen. */
  forDelegation(): readonly ConnectorAccess[] {
    if (this.row?.overflow)
      throw new ToolNotExecutedError('Too many source results to verify a delegated task in this turn')
    return this.row?.proofs.slice() ?? []
  }
  attach(threadId: string) {
    if (!this.row) return
    this.row.threadId = threadId
    this.persist()
  }
  observe(proof: ConnectorAccess) {
    const row = this.row
    if (!row || row.overflow || row.proofs.some((p) => stableDigest(p) === stableDigest(proof))) return
    if (row.proofs.length === maxProofs) row.overflow = true
    else row.proofs.push(proof)
    this.persist()
  }
  private persist() {
    if(!this.detached)this.store.put(kind, this.row!.conversationId, this.row!)
  }
}
