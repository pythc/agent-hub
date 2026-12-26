// Per-run, bounded observations. These are untrusted data, never a tool result
// cache. The host checks the live audience on every projection, including retries.
export interface TeamRead {
  source: string
  connection: string
  tool: string
  binding: string
  request: string
  text: string
  parentOnly?: boolean
}
export class TeamEvidence {
  private sequence = 0
  private readonly rows = new Map<string, TeamRead & { sequence: number }>()
  record(read: TeamRead) {
    const key = JSON.stringify([read.source, read.connection, read.tool, read.binding, read.request, !!read.parentOnly])
    if (this.rows.get(key)?.text === read.text) return
    this.rows.delete(key)
    if (!read.text.trim() || Buffer.byteLength(read.text) > 512) return
    this.rows.set(key, { ...read, sequence: ++this.sequence })
    if (this.rows.size > 64) this.rows.delete(this.rows.keys().next().value!)
  }

  // Newer evidence for the same request supersedes an old observation. A
  // preview is non-consuming and its acknowledgement cannot hide a later read.
  preview(after: number, visible: (read: Readonly<TeamRead>) => boolean, budget = 1536, newestFirst = false) {
    let cursor = after
    const items = []
    for (const row of newestFirst ? [...this.rows.values()].reverse() : this.rows.values()) {
      if (row.sequence <= after || !visible(row)) continue
      const { source, connection, tool, text } = row
      const item = { source, connection, tool, text }
      const bytes = Buffer.byteLength(JSON.stringify(item))
      if (bytes > budget) {
        if (items.length) break
        continue
      }
      items.push(item)
      cursor = Math.max(cursor, row.sequence)
      budget -= bytes
      if (items.length === 4) break
    }
    return { items, cursor }
  }
}
