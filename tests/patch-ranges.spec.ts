import { expect, it } from 'vitest'
import { referenceQuery } from '../src/chat-patch-reference.ts'
import { containsReferenceRange, mapReferenceLine, type ReferencePosition } from '../src/patch-reference.ts'
import { parseHunks } from '../src/worker-patch.ts'
import { patchReference } from '../web/workspace-ui/src/live/patch-history.ts'
import { includesLine, selectEndpoint, selectedLines } from '../web/workspace-ui/src/live/patch-range.ts'
import { patchHref, patchLink, patchPageFor, patchPages } from '../web/workspace-ui/src/live/patch-view.ts'

const id='faad0c6a-2072-4a8a-a90f-25fc80bbb777'
const first={hunk:0,side:'next',number:5} as const
const span=(number:number,end:number,side:'old'|'next'='next',hunk=0):ReferencePosition=>({hunk,line:{side,number,end}})
const sample=(text:string,hash='2345678..3456789')=>
  'diff --git a/file b/file\nindex '+hash+' 100644\n--- a/file\n+++ b/file\n'+text
const source=sample('@@ -1,5 +1,5 @@\n first\n-before\n+quoted\n three\n four\n five\n','1234567..2345678')
const prior=span(1,4)

it('keeps the same first point when growing, shrinking and reversing a same-side, same-hunk selection',()=>{
  const range=selectEndpoint(first,{...first,number:2},5)
  expect(selectedLines(range)).toEqual({side:'next',number:2,end:5})
  expect(selectedLines(selectEndpoint(range.start,{...first,number:6},8))).toEqual({side:'next',number:5,end:6})
  expect(selectedLines(selectEndpoint(range.start,first,8))).toEqual({side:'next',number:5})
  for(const [n,matched] of [[1,false],[2,true],[3,true],[5,true],[6,false]] as const){
    expect(includesLine(selectedLines(range),'next',n)).toBe(matched)
    expect(includesLine(selectedLines(range),'old',n)).toBe(false)
  }
})

it('clears stale endpoints after invalid selections and rejects incomplete or single-line sides',()=>{
  expect(selectEndpoint(first,{...first,side:'old'},5)).toEqual({start:first,issue:'side'})
  expect(selectEndpoint(first,{...first,hunk:1},5)).toEqual({start:first,issue:'hunk'})
  expect(selectEndpoint(undefined,first,0)).toMatchObject({issue:'incomplete'})
  expect(selectEndpoint(undefined,first,1)).toEqual({issue:'single'})
})

it('round trips original and updated ranges on immutable local version links, leaving old link formats intact',()=>{
  for(const net of [false,true])for(const side of ['old','next'] as const){
    const where=span(8,19,side,2)
    const href=patchHref(id,net,where.hunk,where.line)
    expect(href).toBe('#patch/'+id+'/'+(net?'net':'edit')+'/h3/'+side+'/8-19')
    expect(patchLink(href)).toEqual({patchId:id,net,position:where})
    const single=href.slice(0,-3)
    expect(patchLink(single)).toEqual({patchId:id,net,position:{hunk:2,line:{side,number:8}}})
    expect(patchLink(patchHref(id,net,2))).toEqual({patchId:id,net,position:{hunk:2}})
    for(const suffix of ['-0','-1','-8','-09','-12-13','-12/next/3','-12#x','-12?path=foo','-99999999999'])
      expect(patchLink(single+suffix)).toBeUndefined()
    expect(patchLink('https://other.invalid/'+href)).toBeUndefined()
  }
})

it('quotes only the range, file and exact version, without copying source text to a draft',()=>{
  const version={id,scope:'direct',author:'Roppo',at:5,path:'doc [test].md',runId:'run',messageId:'receipt',cursor:'3:1'}
  const text=patchReference(version,s=>s,parseHunks(source)[0],0,true,span(2,4,'old').line)
  expect(text).toContain('原文第 2–4 行')
  expect(text).toContain('(#patch/'+id+'/net/h1/old/2-4)')
  expect(text).not.toMatch(/before|quoted|three|four/)
})

it('limits server input to ordered line numbers belonging to one side and one hunk',()=>{
  const base={kind:'net',hunk:'0',side:'old',line:'2'}
  expect(referenceQuery.parse({...base,end:'5'})).toEqual({kind:'net',hunk:0,side:'old',line:2,end:5})
  for(const invalid of [{end:'1'},{end:'2'},{end:'0'},{end:'7',side:undefined},{line:undefined,end:'4'},
    {end:'7',hunk:undefined},{end:'7',path:'a.ts'},{end:'-1'},{end:'1e5'},{end:'05'}])
    expect(referenceQuery.safeParse({...base,...invalid}).success).toBe(false)
})

it('validates both endpoints before highlighting any part of a range, even across viewer pages',()=>{
  const long=sample('@@ -0,0 +1,720 @@\n'+Array.from({length:720},(_,i)=>'+line '+i+'\n').join(''))
  for(const split of [false,true]){
    const data=patchPages(long,split)
    expect(patchPageFor(data.pages,span(357,364))).toBe(0)
    expect(patchPageFor(data.pages,span(361,720))).toBe(1)
    expect(patchPageFor(data.pages,span(720,721))).toBe(-1)
    expect(patchPageFor(data.pages,span(357,364,'old'))).toBe(-1)
    expect(patchPageFor(data.pages,span(300,300))).toBe(-1)
    expect(patchPageFor(patchPages(long.replace(',720',',721'),split).pages,span(2,4))).toBe(-1)
  }
  expect(containsReferenceRange(long,span(357,364))).toBe(true)
  expect(containsReferenceRange(long,span(719,9999999999))).toBe(false)
  expect(containsReferenceRange(long,span(357,364,'next',1))).toBe(false)
  expect(containsReferenceRange(long.replace(',720',',721'),span(357,364))).toBe(false)
})

it('tracks a verified contiguous range through multiple revisions and confirms each final row',()=>{
  const next=sample('@@ -1,5 +1,6 @@\n+title\n first\n-quoted\n+new\n three\n four\n five\n')
  const later=sample('@@ -2,5 +2,5 @@\n first\n new\n-three\n+updated\n four\n five\n','3456789..4567890')
  expect(mapReferenceLine(source,source,[next,later],later,prior)).toEqual({outcome:'edited',position:span(2,5)})
  expect(mapReferenceLine(source,source,[next,later],later.replace('+updated','+mismatch'),prior))
    .toEqual({outcome:'outside'})
  expect(mapReferenceLine(source,source,[next,later],later,span(3,5,'old')))
    .toEqual({outcome:'edited',position:span(4,6)})
  expect(mapReferenceLine(source,source,[next],next,span(1,3,'old'))).toEqual({outcome:'old'})
})

it('refuses partial mappings when any inner line was deleted, restored, rewritten or separated from its neighbors',()=>{
  const check=(text:string)=>{
    const later=sample(text)
    return mapReferenceLine(source,source,[later],later,prior)
  }
  expect(check('@@ -2 +1,0 @@\n-quoted\n')).toEqual({outcome:'removed'})
  expect(check('@@ -2 +2 @@\n-quoted\n+before\n')).toEqual({outcome:'lineReverted'})
  expect(check('@@ -2,2 +2,2 @@\n-quoted\n-three\n+one\n+two\n')).toEqual({outcome:'rewritten'})
  expect(check('@@ -2,0 +3 @@\n+insertion\n')).toEqual({outcome:'separated'})
  expect(check('@@ -1,4 +1,5 @@\n first\n quoted\n+insertion\n three\n four\n')).toEqual({outcome:'separated'})
  expect(check('@@ -2 +2 @@\n-not the cited text\n+new\n')).toEqual({outcome:'gap'})
  expect(mapReferenceLine(source,source,[],source,span(1,8))).toEqual({outcome:'gap'})
})

it('does not join separated destination hunks or old context cut by an insertion',()=>{
  const addition=sample('@@ -1,3 +1,4 @@\n first\n+new\n quoted\n three\n')
  expect(mapReferenceLine(addition,addition,[],addition,span(1,3,'old'))).toEqual({outcome:'separated'})
  const divided=sample('@@ -1,2 +1,2 @@\n first\n-quoted\n+new\n@@ -3,2 +3,2 @@\n three\n-four\n+last\n')
  expect(mapReferenceLine(source,source,[divided],divided,prior)).toEqual({outcome:'outside'})
})

it('carries every line across sparse hunks only with continuous blob IDs',()=>{
  const patch=sample('@@ -0,0 +1 @@\n+header\n@@ -2 +3 @@\n-quoted\n+changed\n@@ -4 +5 @@\n-four\n+updated\n')
  const view=sample('@@ -1,5 +1,6 @@\n+header\n first\n-before\n+changed\n three\n-four\n+updated\n five\n')
  expect(mapReferenceLine(source,source,[patch],view,prior)).toEqual({outcome:'edited',position:span(2,5)})
  expect(mapReferenceLine(source,source,[patch.replace(/^index .*$/m,'')],view,prior)).toEqual({outcome:'gap'})
  expect(mapReferenceLine(source,source,[patch.replace('2345678','1357911')],view,prior)).toEqual({outcome:'gap'})
})

it('agrees on incomplete, malformed and no-newline hunk boundaries before enabling a range',()=>{
  const eof=sample('@@ -1,2 +1,2 @@\n first\n-last\n\\ No newline at end of file\n+new\n\\ No newline at end of file\n')
  const where=span(1,2)
  expect(containsReferenceRange(eof,where)).toBe(true)
  expect(patchPageFor(patchPages(eof,false).pages,where)).toBe(0)
  for(const malformed of [
    eof.replace('@@ -1,2 +1,2','@@ -0,2 +0,2'),
    eof.replace('@@ -1,2 +1,2','@@ -1,2 +2,2'),
    eof.replace('@@ -1,2 +1,2','@@ -1,2 +1,3'),
    eof.replace(' first\n',' first\n\\ No newline at end of file\n'),
    eof.replace(' first\n','\\ No newline at end of file\n first\n'),
    eof.replace('@@ -1,2 +1,2','@@ -9999999999,2 +9999999999,2'),
  ]){
    expect(containsReferenceRange(malformed,where)).toBe(false)
    for(const split of [false,true]){
      const view=patchPages(malformed,split)
      expect(view.verified).toBe(false)
      expect(patchPageFor(view.pages,where)).toBe(-1)
    }
  }
})
