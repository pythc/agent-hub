import { expect, it } from 'vitest'
import { draftDisplay, withoutReference } from '../src/live/draft-display.ts'
import { reduceDrafts } from '../src/live/conversation-drafts.ts'
import { checkedPatch, draftMatch, insertReference, moveMarks, pendingRevision, type DraftPatch, type PatchSource } from '../src/live/draft-patches.ts'
import { patchReferencePath } from '../src/live/patch-history.ts'

const id = '07efcbb4-5452-4758-b5dd-4a1bc4540c17'
const link = '[Patch · L2–4](#patch/'+id+'/net/h1/next/2-4)'
const quote = 'Review `"private/[file].ts"` '+link+' '
const source: PatchSource = {
  origin: { patchId: id, net: true, position: { hunk: 0, line: { side: 'next', number: 2, end: 4 } } },
  path: 'private/[file].ts', scope: 'direct', since: 14,
}
const draft = { text: 'Private draft', quote: null, skill: null, planMode: false }
const inserted = insertReference(draft, quote, source)
const patch = inserted.patches![0]!.patch
const receipt = (sequence: number, fileId: string, path = source.path, ticketId?: string, previousPath?: string) =>
  ({ sequence, ticketId, fileChanges: [{ id: fileId, path, previousPath, hunks: [] }] })
const initial = receipt(10, id)
const answer = (patchId: string) => ({ state: 'updated' as const, latest: { patchId, net: false }, outcome: 'version' as const })

it('only marks a matching review insertion and sends coordinates alone for verification', () => {
  expect(inserted.text).toBe(draft.text+'\n'+quote)
  const [{ start, end }] = inserted.patches!
  expect(inserted.text.slice(start, end)).toBe(quote.slice('Review '.length).trimEnd())
  expect(insertReference(draft, quote)).toEqual({ text: inserted.text })
  expect(insertReference(draft, quote.replace('/net/', '/edit/'), source)).not.toHaveProperty('patches')
  expect(insertReference({text:''}, 'terminal output')).toEqual({text:'terminal output'})
  expect(insertReference({text:'first\n'}, 'second')).toEqual({text:'first\nsecond'})
  expect(patchReferencePath('selected', patch.origin))
    .toBe('/api/chat/conversations/selected/patches/'+id+'/reference?kind=net&hunk=0&side=next&line=2&end=4')
  expect(patchReferencePath('selected', {patchId:id,net:false})).toMatch(/reference\?kind=edit$/)
})

it('moves untouched coordinates across normal edits and never revives removed or modified links', () => {
  const { text, patches } = inserted
  const prefix = '🙂\n'
  const shifted = moveMarks(patches, text, prefix+text)
  expect(shifted![0]!.patch).toBe(patch)
  expect(shifted![0]!.start).toBe(patches![0]!.start+prefix.length)
  expect(moveMarks(shifted, prefix+text, text)).toEqual(patches)
  expect(moveMarks(patches, text, text+' commentary')).toBe(patches)
  expect(moveMarks(patches, text, text.replace('2-4)', '2-5)'))).toBeUndefined()
  const deleted = moveMarks(patches, text, draft.text)
  expect(deleted).toBeUndefined()
  expect(moveMarks(deleted, draft.text, text)).toBeUndefined()
  const twice = insertReference(inserted, quote, { ...source, since: 21 })
  expect(twice.patches).toHaveLength(2)
  expect(twice.patches![1]!.patch).toBe(patch)
  const last = moveMarks(twice.patches, twice.text, twice.text.slice(inserted.text.length))
  expect(last).toHaveLength(1)
  expect(last![0]!.patch).toBe(patch)
})

it('waits for a newer recorded file edit, follows visible renames and ignores other workers', () => {
  const earlier = receipt(13, 'before-click')
  const other = receipt(15, 'other', 'other.ts')
  const unrelated = [initial, earlier, other, receipt(16, 'wrong-scope', source.path, 'another-worker'), { sequence: 17 }]
  expect(pendingRevision(patch, unrelated)).toBeUndefined()
  expect(pendingRevision(patch, [...unrelated, receipt(18, 'new')])).toBe(18)
  const renamed = receipt(19, 'rename', 'renamed.ts', undefined, source.path)
  expect(pendingRevision(patch, [initial, renamed])).toBe(19)
  const seen = { ...patch, checked: 19 }
  expect(pendingRevision(seen, [initial, renamed, receipt(20, 'different-file')])).toBeUndefined()
  expect(pendingRevision(seen, [initial, renamed, receipt(21, 'edit', 'renamed.ts')])).toBe(21)
  // If the earlier change is outside the visible window, path alone can't rule
  // out an intervening rename. The authorized endpoint can still rule it out.
  expect(pendingRevision(patch, [other])).toBe(15)
  expect(checkedPatch(patch, 15, [other], {state:'current'}).notice).toBeUndefined()
})

it('ignores a change that predates a historical quote or its dismissal, checks again on a later edit', () => {
  const before = receipt(12, 'before')
  const newer = receipt(16, 'new')
  const rows = [initial, before, newer]
  expect(checkedPatch(patch, 16, rows, answer('before')).notice).toBeUndefined()
  expect(checkedPatch(patch, 16, rows, answer('not-in-snapshot')).notice).toBeUndefined()
  const checked = checkedPatch(patch, 16, rows, answer('new'))
  expect(checked.notice).toEqual(answer('new'))
  expect(pendingRevision(checked, rows)).toBeUndefined()
  const dismissed = { ...checked, since: 16, notice: undefined }
  expect(checkedPatch(dismissed, 17, rows, answer('new')).notice).toBeUndefined()
  const newerRows = [...rows, receipt(18, 'latest')]
  expect(pendingRevision(dismissed, newerRows)).toBe(18)
  expect(checkedPatch(dismissed, 18, newerRows, answer('latest')).notice).toEqual(answer('latest'))
  const retry: DraftPatch = { ...checked, notice: { state:'retrying' } }
  expect(pendingRevision(retry, rows)).toBe(16)
})

it('keeps marks local across conversation switches, clear, send, rejection and explicit draft recovery', () => {
  const first = { ...draft, ...inserted }
  const add = (id: string, text: string) => ({ type: 'edit' as const, id, update: () => ({ ...draft, text }) })
  const existing = reduceDrafts(new Map([['a',first]]), add('b', first.text))
  expect(existing.get('b')?.patches).toBeUndefined()
  const cleared = reduceDrafts(existing, { type:'edit',id:'a',update: d => ({ ...d, text:'' }) })
  expect(cleared.has('a')).toBe(false)
  const failure = { type:'settle' as const,id:'a',sent:first,received:false }
  expect(reduceDrafts(cleared, failure).get('a')?.patches).toBe(first.patches)
  expect(reduceDrafts(cleared, {...failure,received:true}).has('a')).toBe(false)
  const next = reduceDrafts(cleared, add('a', 'keep writing'))
  const rejected = reduceDrafts(next, failure)
  expect(rejected.get('a')?.patches).toBeUndefined()
  const restore = {type:'rejectAction' as const,id:'a',text:first.text,insert:true}
  expect(reduceDrafts(rejected, {...restore,insert:false}).get('a')?.patches).toBeUndefined()
  const recovered = reduceDrafts(rejected, restore).get('a')!
  expect(recovered.text).toBe(first.text+'\n\nkeep writing')
  expect(recovered.patches).toEqual(first.patches)
  expect(reduceDrafts(existing, {type:'remove',id:'a'}).has('a')).toBe(false)
  expect(reduceDrafts(existing, {type:'clear'}).size).toBe(0)
})

it('checks a skipped page once and distinguishes older edits from drafts that changed while away', () => {
  const recent = [{sequence:205}, {sequence:206}]
  expect(pendingRevision(patch, recent)).toBeUndefined()
  expect(pendingRevision(patch, recent, true)).toBe(206)
  expect(checkedPatch(patch, 206, recent, answer('x'), 9).notice).toBeUndefined()
  const updated = checkedPatch(patch, 206, recent, answer('x'), 68)
  expect(updated.notice).toEqual(answer('x'))
  expect(pendingRevision(updated, [...recent,{sequence:207}], true)).toBeUndefined()
})

const later = 'b09c3bf8-be42-4047-b184-b52f33a43285'
const next = {
  patchId: later, net: false, position: { hunk: 1, line: {side:'next',number:9,end:11} },
} as const
const latest = { state:'updated', latest:next, outcome:'edited', renamedTo:'new.ts' } as const
const newer: PatchSource = { ...source, origin: next, path:latest.renamedTo, since:18 }
const currentRows = [initial, receipt(18,later,'new.ts',undefined,source.path)]
const marked = checkedPatch(patch,18,currentRows,latest)
const fresh = 'Review `"new.ts"` [Patch · L9–11](#patch/'+later+'/edit/h2/next/9-11) '
const writing = {text:inserted.text+'Keep this.', patches:[{ ...inserted.patches![0]!, patch:marked }]}

it('updates exactly one displayed location in place without touching surrounding comments or other quotes', () => {
  expect(draftMatch(writing, patch.href, newer, currentRows)).toBe(marked)
  const also = insertReference(writing, quote.replace('/2-4)', '/2)'), { ...source,
    origin: {...source.origin,position:{hunk:0,line:{side:'next',number:2}}} })
  const text = 'My words 🙂 '+also.text
  const mixed = { text, patches:moveMarks(also.patches,also.text,text) }
  const replaced = insertReference(mixed, fresh, newer, marked)
  expect(replaced.text).toBe(text.replace(quote,fresh))
  const [first, second] = replaced.patches!
  expect(first!.patch.notice).toBeUndefined()
  expect(first!.patch.origin).toEqual(next)
  expect(replaced.text.slice(second!.start, second!.end)).toBe(quote.replace('/2-4)', '/2)').slice(7).trimEnd())
  expect(pendingRevision(first!.patch,currentRows)).toBeUndefined()
  expect(pendingRevision(first!.patch,[...currentRows,receipt(20,'one-more','new.ts')])).toBe(20)
  expect(insertReference(replaced, fresh, newer, marked)).toBe(replaced)
})

it('never replaces a pasted duplicate, a touched quote, a dismissed notice or an ambiguous mapping', () => {
  const duplicate = insertReference(writing, quote, source)
  const pasted = { ...writing, text:writing.text+quote }
  const changed = writing.text.replace('[file]', '[handwritten]')
  const manual = { text:changed,patches:moveMarks(writing.patches,writing.text,changed) }
  const closed = { ...writing,patches:[{ ...writing.patches[0]!,patch }] }
  const removed = { ...writing,patches:[{ ...writing.patches[0]!,patch:{ ...marked,notice:{...latest,outcome:'removed' as const} } }] }
  for (const example of [duplicate,pasted,manual,closed,removed]) {
    expect(draftMatch(example, patch.href, newer,currentRows)).toBeUndefined()
    expect(insertReference(example, fresh, newer, marked)).toBe(example)
  }
  expect(draftMatch(writing,patch.href,newer,[...currentRows,receipt(19,'new','new.ts')])).toBeUndefined()
  expect(draftMatch(writing,patch.href,source,currentRows)).toBeUndefined()
  expect(insertReference(writing, fresh, {...newer,scope:'other'}, marked)).toBe(writing)
  expect(insertReference(writing, fresh, {...newer,path:'other.ts'}, marked)).toBe(writing)
})

it('keeps distinct line numbers and ranges with shared prefixes independently actionable', () => {
  const short = {...source,origin:{...source.origin,position:{hunk:0,line:{side:'next' as const,number:2}}}}
  const single = insertReference(draft, quote.replace('/2-4)', '/2)'),short)
  const one = {...newer, origin: {...next,position:{hunk:1,line:{side:'next' as const,number:9}}}}
  const observed = checkedPatch(single.patches![0]!.patch,18,currentRows,{...latest,latest:one.origin})
  const combined = {
    text: single.text + quote + quote.replace('/2-4)', '/20)'),
    patches:[{ ...single.patches![0]!, patch:observed }],
  }
  expect(draftMatch(combined,observed.href,one,currentRows)).toBe(observed)
})

it('shares a single check after restoring an unsent quote alongside a repeated location', () => {
  const active = {...draft,...writing}
  const record = new Map([['a',active]])
  const sent = {...draft,...inserted}
  const rejected = reduceDrafts(record,{type:'settle',id:'a',received:false,sent})
  const kept = reduceDrafts(rejected,{type:'rejectAction',id:'a',text:sent.text,insert:true}).get('a')!
  expect(kept.patches).toHaveLength(2)
  expect(kept.patches![0]!.patch).toBe(kept.patches![1]!.patch)
  expect(draftMatch(kept, patch.href, newer, currentRows)).toBeUndefined()
})

it('keeps original review links on the wire while shortening the editable text and full selections', () => {
  const plain = draftDisplay(inserted.text)
  expect(plain.text).toBe(inserted.text)
  const visible = draftDisplay(inserted.text, inserted.patches)
  expect(visible.text).toBe('Private draft\nReview 〔1〕 ')
  expect(visible.copy(0, visible.text.length)).toBe(inserted.text)
  const [m] = visible.items
  expect(visible.copy(m.start, m.end)).toBe(quote.slice('Review '.length).trimEnd())
  expect(visible.copy(m.start + 1, m.end)).toBeUndefined()
  expect(visible.edit(visible.text)).toBe(inserted.text)
  expect(visible.edit(visible.text+'请核实')).toBe(inserted.text+'请核实')
  expect(visible.edit('🧑‍🏫'+visible.text)).toBe('🧑‍🏫'+inserted.text)
  expect(visible.edit(visible.text.replace('〔1〕','原文'))).toBe('Private draft\nReview 原文 ')
  expect(visible.edit('')).toBe('')
  expect(visible.edit('〔1〕')).toBe('〔1〕')
  expect(visible.edit(visible.text+'〔1〕')).toBe(inserted.text+'〔1〕')
  expect(draftDisplay(inserted.text+'〔1〕', inserted.patches).items).toHaveLength(0)
  expect(draftDisplay('〔1〕').items).toHaveLength(0)
})

it('preserves prose between duplicate quotes, keeps stable numbers and never trims a preexisting break', () => {
  const twins = insertReference(inserted, quote, source)
  const single = withoutReference(twins.text, twins.patches![0]!, twins.patches!)
  expect(single.text).toBe(inserted.text)
  expect(draftDisplay(single.text, single.patches).text).toBe('Private draft\nReview 〔2〕 ')
  const together = insertReference({ ...inserted, text: inserted.text+'甲' }, quote, source)
  const text = together.text+'乙'
  const view = draftDisplay(text, together.patches)
  expect(view.text).toBe('Private draft\nReview 〔1〕 甲\nReview 〔2〕 乙')
  expect(view.edit(view.text.replace('甲','看看'))).toBe(text.replace('甲','看看'))
  expect(view.edit('〔2〕 '+view.text)).toBe('〔2〕 '+text)
  expect(view.edit(view.text.replace('〔1〕 甲\nReview 〔2〕','合并'))).toBe('Private draft\nReview 合并 乙')
  const removed = withoutReference(text, together.patches![0]!, together.patches!).text
  expect(removed).toBe('Private draft\n甲\n'+quote+'乙')
  expect(draftDisplay(removed, moveMarks(together.patches, text, removed)).text).toBe('Private draft\n甲\nReview 〔2〕 乙')
  for (const before of ['第一行','第一行\n','已有 〔1〕','']) {
    const out = insertReference({text:before}, quote, source)
    expect(withoutReference(out.text, out.patches![0]!, out.patches!).text).toBe(before)
    expect(draftDisplay(out.text, out.patches).items[0]!.badge).toBe(before.includes('〔1〕') ? 2 : 1)
  }
})
