import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { sandboxEnvironment, workspaceGitPath } from '#roppo-harness'
import { workspaceGitWrites } from '../src/direct-sandbox.ts'
import { gitIdentity } from '../src/git-identity.ts'

const roots: string[] = []
function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-session-git-')))
  roots.push(root)
  return root
}
afterEach(() => {
  vi.unstubAllEnvs()
  for (const root of roots.splice(0)) rmSync(root, { recursive:true, force:true })
})

it('stops at the session boundary even from a subfolder and sees later git init in the same environment', () => {
  const outer=fixture(), session=join(outer,'sessions','one'), cwd=join(session,'nested')
  mkdirSync(cwd,{recursive:true})
  const env=sandboxEnvironment(fixture(), undefined, false, session)
  execFileSync('git',['init','-q',outer],{env})
  const discover=()=>spawnSync('git',['rev-parse','--show-toplevel'],{cwd,env,encoding:'utf8'})
  expect(discover().status).not.toBe(0)
  execFileSync('git',['init','-q',session],{env})
  expect(discover().stdout.trim()).toBe(session)
})

it.runIf(process.platform!=='win32')('reads only identity fields from the chat, ignoring redirected config and includes', () => {
  const session=fixture(), dir=join(session,'.git'), local=join(dir,'config')
  const global=join(session,'global'), extra=join(session,'extra')
  mkdirSync(dir)
  vi.stubEnv('GIT_CONFIG_GLOBAL',global)
  writeFileSync(global,'[user]\nname=Global\nemail=owner@example.test\n')
  writeFileSync(extra,'[user]\nname=Other\n')
  writeFileSync(local,'[user]\nname=Checkout\n[core]\nhooksPath=other\n[include]\npath='+extra+'\n')
  expect(Object.fromEntries(gitIdentity({session}))).toEqual({'user.name':'Checkout','user.email':'owner@example.test'})
  expect(gitIdentity({session,commitName:'Custom'}).get('user.name')).toBe('Custom')
  rmSync(local)
  symlinkSync(extra,local)
  expect(gitIdentity({session}).get('user.name')).toBe('Global')
})

it.runIf(process.platform!=='win32')('limits sandbox Git writes to private checkout metadata even with another registered tree', () => {
  const state=fixture(), cwd=join(state,'assistant-workspaces',randomUUID())
  const common=workspaceGitPath(state,cwd), admin=join(common,'worktrees',basename(cwd))
  mkdirSync(cwd,{recursive:true})
  mkdirSync(admin,{recursive:true})
  for(const name of ['objects','refs/heads','logs/refs/heads']) mkdirSync(join(common,name),{recursive:true})
  expect(workspaceGitWrites(state,cwd,common)).toEqual([
    admin,join(common,'objects'),join(common,'refs/heads'),join(common,'logs/refs/heads'),
  ])
  expect(workspaceGitWrites(state,cwd,workspaceGitPath(state,join(state,'assistant-workspaces',randomUUID())))).toEqual([])
  expect(workspaceGitWrites(state,cwd,join(state,'project','.git'))).toEqual([])
  expect(workspaceGitWrites(state,cwd)).toEqual([])
  rmSync(join(common,'refs'),{recursive:true})
  symlinkSync(fixture(),join(common,'refs'))
  expect(()=>workspaceGitWrites(state,cwd,common)).toThrow('metadata path was replaced')
})
