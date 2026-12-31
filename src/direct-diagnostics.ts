import type { HarnessExtension, RuntimeFact } from '#roppo-harness'

/** A host-projected subset of LSP Diagnostic. No related files, source or command objects. */
export type Diagnostic = {
  range: { start: { line: number; character: number } }
  severity?: number
  code?: number | string
  message: string
}
type Document = { agentId?: string; path: string; revision: string }
export interface DiagnosticSource {
  /** Check both the actor's current read grant and the current document revision. */
  current(document: Readonly<Document>): boolean
  pull(
    document: Readonly<Document>,
    signal: AbortSignal,
  ): Promise<{ revision: string; items: readonly Diagnostic[] }>
}

type Entry = { doc: Document; controller: AbortController; lines?: string[] }
function summarize(items: readonly Diagnostic[]) {
  const sorted = items
    .filter(
      (d) =>
        Number.isSafeInteger(d.range.start.line) &&
        d.range.start.line >= 0 &&
        Number.isSafeInteger(d.range.start.character) &&
        d.range.start.character >= 0,
    )
    .sort(
      (a, b) =>
        (a.severity ?? 1) - (b.severity ?? 1) ||
        a.range.start.line - b.range.start.line ||
        a.range.start.character - b.range.start.character ||
        a.message.localeCompare(b.message),
    )
  const lines = new Set<string>()
  for (const d of sorted) {
    const { line, character } = d.range.start
    const text = d.message.replace(/\s+/gu, ' ').trim()
    if (!text) continue
    lines.add(
      [line + 1, character + 1, d.severity ?? 1, String(d.code ?? '').slice(0, 24), text.slice(0, 180)].join(' '),
    )
    if (lines.size === 10) break
  }
  return [...lines]
}

/** No filesystem or subprocess authority. One instance belongs to a single Direct run. */
export class DirectDiagnostics {
  private entries = new Map<string, Entry>()
  constructor(private source: DiagnosticSource) {}
  changed(agentId: string | undefined, path: string, revision: string) {
    const doc = Object.freeze({ agentId, path, revision })
    const key = JSON.stringify([agentId, path])
    this.entries.get(key)?.controller.abort()
    this.entries.delete(key)
    const controller = new AbortController()
    const entry: Entry = { doc, controller }
    this.entries.set(key, entry)
    if (this.entries.size > 128) {
      const oldest = this.entries.keys().next().value!
      this.entries.get(oldest)?.controller.abort()
      this.entries.delete(oldest)
    }
    // Never let a diagnostic failure change the receipt for an already applied edit.
    void Promise.resolve()
      .then(async () => {
        if (!this.current(entry)) return
        const result = await this.source.pull(doc, controller.signal)
        if (result.revision === doc.revision && this.current(entry)) entry.lines = summarize(result.items)
      })
      .catch(() => {})
  }
  private current({ doc, controller }: Entry) {
    try {
      return !controller.signal.aborted && this.source.current(doc)
    } catch {
      return false
    }
  }
  extension(agentId?: string): HarnessExtension {
    return {
      id: 'direct-diagnostics',
      version: '1',
      beforeModel: () => {
        const facts: RuntimeFact[] = []
        let remaining = 30
        for (const entry of [...this.entries.values()].reverse()) {
          const { doc, lines } = entry
          if (doc.agentId !== agentId || !lines || !this.current(entry)) continue
          const current = () => this.current(entry)
          const items = lines.length ? lines : ['no reported diagnostics']
          for (const [i, line] of items.entries()) {
            facts.push({ key: doc.path + '#' + i, revision: doc.revision, summary: line, current })
            if (!--remaining) return facts
          }
        }
        return facts
      },
    }
  }
  close() {
    for (const entry of this.entries.values()) entry.controller.abort()
    this.entries.clear()
  }
}
