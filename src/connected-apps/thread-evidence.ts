import { randomUUID } from 'node:crypto'
import type { ConnectorAccess } from '../direct-mcp.ts'
import type { Store } from '../store.ts'
import { stableDigest } from '../sources.ts'

interface Evidence {
  conversationId: string
  threadId?: string
  // Older releases must reopen a thread whose complete provenance uses the ledger.
  proofs: ConnectorAccess[]
  overflow?: boolean
  ledger?: {id:string; count:number}
}

const kind = 'direct-app-context'
const proofKind = 'direct-app-proof'
interface ProofEntry {conversationId:string; proof:ConnectorAccess}
const identity = (row: Evidence | undefined) => row && (row.ledger?.id ?? stableDigest(row))

export async function verifyAppProofs(proofs: readonly ConnectorAccess[], verify: (proof: ConnectorAccess) => Promise<void>) {
  // Bound provider concurrency even when a conversation has a large history of app reads.
  for (let offset = 0; offset < proofs.length; offset += 4)
    await Promise.all(proofs.slice(offset, offset + 4).map(verify))
}

/** Retain exact, deduplicated provenance outside the prompt and append one row per new proof. */
export class AppThreadEvidence {
  private row?: Evidence
  private origin?: string
  private proofs = new Map<string, ConnectorAccess>()
  private detached = false
  constructor(private readonly store: Store) {}

  async resume(
    conversationId: string,
    threadId: string | undefined,
    verify: (proof: ConnectorAccess) => Promise<void>,
    legacyGitHub = false,
  ) {
    const old = this.store.get<Evidence>(kind, conversationId)
    this.row = {conversationId, threadId, proofs:[], overflow:true, ledger:{id:randomUUID(),count:0}}
    this.origin = identity(old)
    this.proofs.clear()
    this.detached = false
    if (!threadId) return true
    if (!old) return !legacyGitHub
    if (old.threadId !== threadId) return false
    const proofs = this.load(old)
    if (!proofs || !await this.verified(proofs, verify)) return false
    if (old.ledger) this.row = old
    this.proofs = new Map(proofs.map(proof=>[stableDigest(proof),proof]))
    return true
  }

  private load(row: Evidence): ConnectorAccess[] | undefined {
    if (!row.ledger) return row.overflow ? undefined : row.proofs
    const {id,count}=row.ledger
    const entries=this.store.db.prepare('SELECT body FROM records WHERE kind=? AND id>=? AND id<? ORDER BY id')
      .all(proofKind,id+':',id+';')
    if (entries.length !== count) return
    const proofs: ConnectorAccess[] = []
    for (const entry of entries) {
      const record = JSON.parse(String(entry.body)) as Partial<ProofEntry>
      if (record.conversationId !== row.conversationId || !record.proof) return
      proofs.push(record.proof)
    }
    return proofs
  }

  private async verified(proofs: readonly ConnectorAccess[], verify: (proof: ConnectorAccess) => Promise<void>) {
    try { await verifyAppProofs(proofs,verify); return true } catch { return false }
  }

  async resumeDetached(threadId: string, verify: (proof: ConnectorAccess) => Promise<void>) {
    if (this.row?.threadId !== threadId || !await this.verified(this.forDelegation(),verify)) return false
    this.detached = true
    return true
  }

  /** A generated task or file proposal may carry any connector text the parent has seen. */
  forDelegation(): readonly ConnectorAccess[] {
    return [...this.proofs.values()]
  }

  attach(threadId: string) {
    if (!this.row) return
    this.row = {...this.row,threadId}
    this.persist()
  }

  observe(proof: ConnectorAccess) {
    if (!this.row) return
    const key = stableDigest(proof)
    if (this.proofs.has(key)) return
    this.persist({key,proof})
    this.proofs.set(key,proof)
  }

  private persist(entry?: {key:string; proof:ConnectorAccess}) {
    if (this.detached) return
    const row=this.row!, ledger=row.ledger!
    this.store.atomic(()=>{
      const saved=this.store.get<Evidence>(kind,row.conversationId)
      // A retired background activation may still verify its own results. Only the
      // activation holding the persisted context can replace its provenance.
      if (identity(saved) !== this.origin) return
      const current = saved?.ledger?.id === ledger.id ? saved.ledger : undefined
      let count = current?.count ?? this.proofs.size
      const saveProof = (key: string, proof: ConnectorAccess) =>
        this.store.put(proofKind,ledger.id+':'+key,{conversationId:row.conversationId,proof} satisfies ProofEntry)
      if (!current) {
        for (const [key,proof] of this.proofs) saveProof(key,proof)
        if (saved?.ledger) this.store.db.prepare('DELETE FROM records WHERE kind=? AND id>=? AND id<?')
          .run(proofKind,saved.ledger.id+':',saved.ledger.id+';')
      }
      if (entry && !this.store.get<ProofEntry>(proofKind,ledger.id+':'+entry.key)) {
        saveProof(entry.key,entry.proof)
        count++
      }
      this.store.put(kind,row.conversationId,{...row,ledger:{id:ledger.id,count}})
      this.origin = ledger.id
    })
  }
}
