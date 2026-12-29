import { describe, expect, it } from 'vitest'
import type { WorkSearchHit } from '../../shared/work-search'
import { appendRecords } from '../src/live/work-search'

const source = { conversationId: 'chat1', conversation: 'Assistant', runId: 'run', at: 1 }
const first: WorkSearchHit = { ...source, kind: 'patch', patchId: 'one', messageId: 'first', path: 'notes.md' }
const second: WorkSearchHit = { ...first, patchId: 'two', messageId: 'second' }

describe('work search result identity', () => {
  it('preserves two revisions with the same subject and filters only exact duplicates within and between pages', () => {
    const attachment: WorkSearchHit = { ...source, kind: 'upload', attachmentId: 'one', messageId: 'first', name: 'notes.md' }
    const other = { ...first, conversationId: 'chat2' }
    expect(appendRecords([first], [first, attachment, second, other, second])).toEqual([first, attachment, second, other])
  })
  it('keeps run, model, delivery and individual calls separate even if the identifiers coincide', () => {
    const rows: WorkSearchHit[] = [
      { ...source, kind: 'run', outcome: 'uncertain' },
      { ...source, kind: 'model', callId: 'run', name: 'model', outcome: 'interrupted' },
      { ...source, kind: 'call', callId: 'run', name: 'direct_read', outcome: 'failed' },
      { ...source, kind: 'delivery', deliveryId: 'run', messageId: 'first', name: 'notes.md' },
    ]
    expect(appendRecords(rows, rows)).toEqual(rows)
    expect(appendRecords([], rows)).toEqual(rows)
  })
})
