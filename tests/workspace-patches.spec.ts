import { expect, it } from 'vitest'
import { orderPatches, patchGroups, patchReference, type PatchVersion } from '../web/workspace-ui/src/live/patch-history.ts'
import { patchHref, patchLink, patchPageFor, patchPages, patchRows } from '../web/workspace-ui/src/live/patch-view.ts'
import { parseHunks } from '../src/worker-patch.ts'

const sample = [
  'diff --git a/doc b/doc', '--- a/doc', '+++ b/doc', '@@ -3,3 +3,4 @@ heading', ' before',
  '-old', '+new', '+extra', ' after', '@@ -30 +31 @@', '-old end', '\\ No newline at end of file', '+new end', '',
].join('\n')
const v = (id: string, scope = 'direct', runId = 'a'): PatchVersion => ({
  id, scope, runId, messageId: id, cursor: '1:1', path: 'a b.md', at: 10, author: 'Roppo',
})

it('keeps distinct task workspaces apart while preserving newest-first revisions of the same file', () => {
  const groups = patchGroups([v('2'), v('A', 'worker-a'), v('1', 'direct', 'old'), v('B', 'worker-b')])
  expect(groups.map(g => g.versions.map(version => version.id))).toEqual([['2', '1'], ['A'], ['B']])
})

it('keeps old pinned versions in receipt order across paginated loads, even at the same millisecond', () => {
  const recent = { ...v('recent'), cursor: '100:1' }
  const old = { ...v('old'), cursor: '1:2' }
  const nextPage = [{ ...v('sibling'), cursor: '100:0' }, { ...v('middle'), cursor: '99:999' }, old]
  expect(orderPatches([recent, old, ...nextPage]).map(i => i.id)).toEqual(['recent', 'sibling', 'middle', 'old'])
})

it('resets line numbers per hunk and aligns uneven replacements in split view', () => {
  const [a, b] = parseHunks(sample)
  expect(patchRows(a!, false).rows.map(([line]) => [line?.old, line?.next]))
    .toEqual([[3,3],[4,undefined],[undefined,4],[undefined,5],[5,6]])
  const split = patchRows(a!, true)
  expect(split.complete).toBe(true)
  expect(split.rows.map(([l,r])=>[l?.code,r?.code])).toEqual([
    ['before','before'],['old','new'],[undefined,'extra'],['after','after'],
  ])
  const ending = patchRows(b!, true)
  expect(ending.rows).toEqual([[{ kind:'remove', old:30, code:'old end', marker:'\\ No newline at end of file' },
    {kind:'add', next:31, code:'new end'}]])
})

it('shows every hunk and bounds per-page DOM for very long recordings', () => {
  const patch = '--- a/source\n+++ b/source\n@@ -0,0 +1,1000 @@\n' +
    Array.from({length:1000}, (_, i) => '+'+i+'\n').join('') + '@@ -3500 +4500 @@\n-left\n+right\n'
  for (const split of [false, true]) {
    const { pages, positions, incomplete } = patchPages(patch, split)
    expect(incomplete).toBe(false)
    expect(pages).toHaveLength(3)
    expect(positions).toEqual([0, 2])
    expect(patchPageFor(pages,{hunk:0,line:{side:'next',number:721}})).toBe(2)
    expect(patchPageFor(pages,{hunk:0,line:{side:'old',number:721}})).toBe(-1)
    expect(patchPageFor(pages,{hunk:1})).toBe(2)
    expect(pages.flatMap(page=>page.flatMap(part=>part.rows))).toHaveLength(split?1001:1002)
    expect(pages.at(-1)?.at(-1)?.rows[0]?.[0]?.old).toBe(3500)
  }
  expect(patchPages(sample.replace('+extra\n',''),false).incomplete).toBe(true)
  expect(patchPages('diff --git a/file b/file\nGIT binary patch\nbinary-data', true).binary).toBe(true)
})

it('keeps exact anchors in the editable draft without adding the contents of the user’s file', () => {
  const hunk = parseHunks(sample)[1]!
  const quote = patchReference(v('immutable-1'), s=>s, hunk, 1)
  expect(quote).toContain('"a b.md"')
  expect(quote).toContain('immutable-1')
  expect(quote).toContain('第 2 处 @@ -30 +31 @@')
  expect(quote).not.toContain('old end')
  const comment = patchReference({...v('immutable-1'), path:'file`\\n\u202e*.md'}, s=>s, hunk, 1, false,
    {side:'next',number:31})
  expect(comment).toContain('改后第 31 行')
  expect(comment).toContain('file\\u0060\\\\n\\u202e*.md')
  expect(comment).not.toContain('new end')
  expect(patchReference(v('immutable-2'), s=>s, undefined, undefined, true)).toContain('本轮净变化')
})

it('only recognizes local immutable review anchors, without allowing another origin, thread, command or path', () => {
  const id = 'f7d978e1-58fd-433a-b30c-d98e8d221c6e'
  const ref = patchHref(id,true,2,{side:'old',number:30})
  expect(patchLink(ref)).toEqual({patchId:id,net:true,position:{hunk:2,line:{side:'old',number:30}}})
  expect(patchLink(patchHref(id,false))).toMatchObject({patchId:id,net:false})
  for (const invalid of ['https://example.test/'+ref,'//other/'+ref,'/chat'+ref,ref+'?run=foo',ref+'/open',
    ref.replace('/h3','/h0'), ref.replace('/old','/file'), ref.replace('/30','/0'),ref.replace(id,'../id')]) {
    expect(patchLink(invalid)).toBeUndefined()
  }
})
