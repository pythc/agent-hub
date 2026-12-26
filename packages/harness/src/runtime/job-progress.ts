import { createHash } from 'node:crypto'

// A cursor identifies the next UTF-16 output offset or the number of immutable
// checkpoints already seen. It does not confer read permission.
function cursor(id: string, until: string, revision: number) {
  const tag = createHash('sha256').update(JSON.stringify([id, until, revision])).digest('hex').slice(0, 16)
  return revision + '.' + tag
}

export function jobProgressPosition(id: string, until: string, after?: string) {
  if (after === undefined) return 0
  const position = Number(after.split('.')[0])
  if (!Number.isSafeInteger(position) || position < 0 || after !== cursor(id, until, position))
    throw Error('Invalid progress cursor for this job or condition')
  return position
}

export function jobCheckpointProgress(id: string, revision: number, after?: string) {
  const previous = jobProgressPosition(id, 'checkpoint', after)
  if (!Number.isSafeInteger(revision) || revision < previous) throw Error('Checkpoint cursor exceeds available history')
  return { revision, after: cursor(id, 'checkpoint', revision),
    ...(revision > previous && { reason: 'checkpoint' as const, first: previous + 1, count: revision - previous }) }
}

function failedRow(line: string) {
  if (line.length > 8192 || !line.includes('{')) return false
  try { return JSON.parse(line)?.status === 'failed' } catch { return false }
}

/** Feed decoded chunks starting at the beginning of one append-only stream.
 * snapshot() coalesces the matching records up to this point. Resume a new
 * wait using its cursor. Never expose the body of a matched record. */
export class JobOutputProgress {
  private readonly literal: string
  private readonly previous: number
  private total = 0
  private pending = ''
  private skipped = 0
  private first = 0
  private count = 0

  constructor(private readonly id: string, private readonly until: string, after?: string) {
    this.previous = jobProgressPosition(id, until, after)
    this.literal = until.startsWith('text:') ? until.slice(5) : ''
    if (until !== 'failure' && (!this.literal || this.literal.length > 160))
      throw Error('Shell progress requires failure or text:<literal> (1–160 characters)')
  }

  append(chunk: string, final = false) {
    const start = Math.max(this.total, this.previous)
    const data = this.pending + chunk.slice(start - this.total)
    this.total += chunk.length
    if (this.total < this.previous) return
    const origin = start - this.pending.length
    let from = 0
    if (this.literal) {
      while (true) {
        const index = data.indexOf(this.literal, from)
        if (index < 0) break
        if (!this.count++) this.first = origin + index
        from = index + this.literal.length
      }
      // Keep a potential boundary match on a timed-out wait.
      this.pending = final ? '' : data.slice(Math.max(from, data.length - this.literal.length + 1))
      return
    }

    while (from < data.length) {
      const newline = data.indexOf('\n', from)
      if (newline < 0 && !final) break
      const end = newline < 0 ? data.length : newline
      if (!this.skipped && end - from <= 8192 && failedRow(data.slice(from, end))) {
        if (!this.count++) this.first = origin + from
      }
      this.skipped = 0
      from = end + 1
    }
    // An oversized JSONL record cannot match. Retain only its length so
    // resuming before the next newline cannot match a fragment of that row.
    if (this.skipped || data.length - from > 8192) {
      this.skipped = final ? 0 : this.skipped + data.length - from
      this.pending = ''
    } else this.pending = data.slice(from)
  }

  snapshot() {
    if (this.total < this.previous) throw Error('Progress cursor exceeds available output')
    const revision = this.total - this.pending.length - this.skipped
    return { revision, after: cursor(this.id, this.until, revision),
      ...(this.count && { reason: this.literal ? 'text' as const : 'failure' as const, offset: this.first, count: this.count }) }
  }
}
