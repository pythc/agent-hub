import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { commitRepository, localCommitHistory, remoteCommitHistory } from '../src/chat-commit-trail.ts'

test('reads the registered checkout and folds actual merge commits under their parent', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-trail-')))
  const signal = new AbortController().signal
  const git = (...args: string[]) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  try {
    git('init','-b','main')
    git('config','user.name','Test author')
    git('config','user.email','test@example.invalid')
    git('config','commit.gpgsign','false')
    mkdirSync(join(cwd,'notes'))
    writeFileSync(join(cwd,'notes','release.md'),'Guide')
    git('add','notes')
    git('commit','-m','docs: add guide')
    git('checkout','-b','feature/checks')
    writeFileSync(join(cwd,'notes','checks.md'),'Checks')
    git('add','notes')
    git('commit','-m','feat: add checks','-m','Verify all links before release.')
    const feature = git('rev-parse','HEAD')
    git('checkout','main')
    git('merge','--no-ff','feature/checks','-m','Merge checks')
    expect(await commitRepository(cwd,signal)).toBe(cwd)
    expect(await commitRepository(join(cwd,'notes'),signal)).toBeUndefined()
    const main = await localCommitHistory(cwd,undefined,signal)
    expect(main.branch).toBe('main')
    expect(main.commits.map(commit=>commit.message)).toEqual(['Merge checks','docs: add guide'])
    expect(main.commits[0]?.commits).toMatchObject([{id:feature,kind:'feature',
      body:'Verify all links before release.',author:{name:'Test author'}}])
    expect(main.hasMore).toBe(false)
    expect((await localCommitHistory(cwd,'feature/checks',signal)).commits[0]?.id).toBe(feature)
    git('checkout','--detach',feature)
    expect((await localCommitHistory(cwd,undefined,signal)).branch).toBe('HEAD')
  } finally {
    rmSync(cwd,{recursive:true,force:true})
  }
})

test('anchors bounded remote history at the selected tip and excludes main commits from merged branches', () => {
  const commit = (sha: string, parents: string[], message: string) => ({
    sha, parents:parents.map(sha=>({sha})),commit:{message},
  })
  const data = remoteCommitHistory([
    commit('side',['base'],'feat: branch change'),
    commit('merge',['main','side'],'Merge feature/checks'),
    commit('main',['base'],'fix: existing issue'),
    commit('base',['older'],'Initial commit'),
  ],'merge')
  expect(data.commits.map(entry=>entry.id)).toEqual(['merge','main','base'])
  expect(data.commits[0]?.commits?.map(entry=>entry.id)).toEqual(['side'])
  expect(data.hasMore).toBe(true)
})

test('pages the selected first-parent history and rejects a cursor after the branch moves', async () => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-trail-pages-')))
  const signal = new AbortController().signal
  const git = (...args: string[]) => execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
  try {
    git('init','-b','main')
    git('config','user.name','Test author')
    git('config','user.email','test@example.invalid')
    git('config','commit.gpgsign','false')
    for (let index=0; index<23; index++) git('commit','--allow-empty','-m','Entry '+index)
    const recent = await localCommitHistory(cwd,'main',signal)
    expect(recent.hasMore).toBe(true)
    const page = {offset: recent.commits.length, cursor: recent.commits.at(-1)!.id}
    const older = await localCommitHistory(cwd,'main',signal,page)
    expect(older.commits.map(item=>item.message)).toEqual(['Entry 2','Entry 1','Entry 0'])
    expect(older.hasMore).toBe(false)
    await expect(localCommitHistory(cwd,'deleted',signal,page)).rejects.toThrow('changed')
    git('commit','--allow-empty','-m','New tip')
    await expect(localCommitHistory(cwd,'main',signal,page)).rejects.toThrow('changed')
  } finally {
    rmSync(cwd,{recursive:true,force:true})
  }
})

test('limits older remote history to verified entries returned for the chosen branch', () => {
  const rows = Array.from({length:24},(_,index)=>({
    sha:String(index), parents:[{sha:String(index+1)}], commit:{message:'Entry '+index},
  }))
  const first = remoteCommitHistory(rows)
  const page = {offset: first.commits.length, cursor: first.commits.at(-1)!.id}
  expect(first.limited).toBeUndefined()
  const rest = remoteCommitHistory(rows,rows[0]!.sha,page)
  expect(rest.commits.map(item=>item.id)).toEqual(['20','21','22','23'])
  expect(rest.limited).toBe(true)
  expect(()=>remoteCommitHistory(rows,rows[1]!.sha,page)).toThrow('changed')
})
