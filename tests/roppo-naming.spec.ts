import {execFileSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, expect, it} from 'vitest'
import {configSchema, loadConfig} from '../src/config.ts'
import {clientConfig, installClient} from '../src/clients.ts'
import {personalDirectory} from '../src/product-paths.ts'
import {branchKey, canPublishBranch, isDeliveryBranch, managedBranch, matchesTaskBranch} from '../src/delivery-branch.ts'
import {managedWorkspacePath, prepareWorkspace} from '../src/workspace.ts'
import {Store} from '../src/store.ts'

const roots:string[] = []
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'roppo-naming-'))
  roots.push(root)
  return root
}
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, {recursive:true,force:true})
})

it('uses the existing personal installation even when the terminal has its own directory', () => {
  const home=fixture(), current=join(home,'.roppo'), previous=join(home,'.agent-hub')
  expect(personalDirectory(home)).toBe(current)
  mkdirSync(join(current,'terminal'), {recursive:true})
  mkdirSync(previous)
  writeFileSync(join(previous,'config.json'),'{}')
  expect(personalDirectory(home)).toBe(previous)
  writeFileSync(join(current,'config.json'),'{}')
  expect(personalDirectory(home)).toBe(current)
})

it('keeps configuration and MCP credentials in the same installation and respects explicit paths', () => {
  const root=fixture(), file=join(root,'config.json')
  const sources=[{id:'local',kind:'local',allowedActors:['operator'],cwd:root}]
  writeFileSync(file,JSON.stringify({sources}))
  function check(directory:string) {
    expect(loadConfig(file).stateDir).toBe(join(root,directory))
    const client=clientConfig({client:'cursor',root})
    expect(client.name).toBe('roppo')
    expect(client.server.args.at(-1)).toBe(join(root,directory,'access-token'))
  }
  check('.roppo')
  mkdirSync(join(root,'.superagent'))
  check('.superagent')
  mkdirSync(join(root,'.roppo'))
  check('.roppo')
  writeFileSync(file,JSON.stringify({sources,stateDir:'custom'}))
  expect(loadConfig(file).stateDir).toBe(join(root,'custom'))
})

it('updates only the old stock commit identity when loading saved settings', () => {
  const defaults={commitName:'Super-agent',commitEmail:'superagent@localhost.invalid'}
  const parse=(delivery:object)=>configSchema.shape.delivery.parse(delivery)
  expect(parse(defaults)).toMatchObject({commitName:'Roppo',commitEmail:'roppo@localhost.invalid'})
  const custom={...defaults,commitEmail:'author@example.org'}
  expect(parse(custom)).toMatchObject(custom)
})

it('does not add a duplicate MCP server for a client with an earlier installation', () => {
  const root=fixture(), file=join(root,'mcp.json'), options={client:'cursor' as const,root,file}
  writeFileSync(file,JSON.stringify({mcpServers:{'agent-hub':clientConfig(options).definition}}))
  expect(installClient(options).changed).toBe(false)
  expect(()=>installClient({...options,tokenFile:join(root,'different')})).toThrow('earlier Roppo')
})

it('does not run a user preparation command twice when opening a pre-upgrade workspace', async() => {
  const root=fixture(), config=configSchema.parse({stateDir:root,sources:[{id:'local',kind:'local',allowedActors:['operator'],cwd:root,
    sandbox:'workspace-write', workspace:{mode:'directory',prepare:{command:'never-run-this-command',args:[]}}}]})
  const cwd=managedWorkspacePath(root,'task')
  mkdirSync(cwd,{recursive:true})
  writeFileSync(join(cwd,'.superagent-prepared'),'prepared\n')
  expect(await prepareWorkspace(config,config.sources[0]!,'task')).toBe(cwd)
})

it('creates real worktrees under the active prefix and keeps old and pinned branches scoped to their task', async() => {
  const root=fixture(), stateDir=join(root,'state'), cwd=join(root,'repo')
  mkdirSync(cwd)
  const git=(repo:string,...args:string[])=>execFileSync('git',args,{cwd:repo,encoding:'utf8',stdio:'pipe'}).trim()
  git(cwd,'init','-b','main')
  git(cwd,'-c','user.name=Test','-c','user.email=test@localhost.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-m','Test')
  const config=configSchema.parse({stateDir,sources:[{id:'repo',kind:'github',repository:'org/repo',cwd,sandbox:'workspace-write'}]})
  const store=new Store(join(root,'state.db'))
  try {
    const branch=managedBranch('a')
    expect(branch).toMatch(/^roppo\/[a-f0-9]{20}$/)
    expect(config.delivery).toMatchObject({commitName:'Roppo',commitEmail:'roppo@localhost.invalid'})
    expect(git(await prepareWorkspace(config,config.sources[0]!,'a'),'branch','--show-current')).toBe(branch)
    config.delivery.branchPrefix='feature_2/'
    const next=managedBranch('b',config.delivery.branchPrefix)
    expect(git(await prepareWorkspace(config,config.sources[0]!,'b'),'branch','--show-current')).toBe(next)
    expect(isDeliveryBranch(next)).toBe(true)
    expect(git(cwd,'branch','--show-current')).toBe('main')
    const old=managedBranch('a','superagent/')
    expect(canPublishBranch(store,'a',old,config.delivery)).toBe(true)
    expect(matchesTaskBranch(store,'b',old)).toBe(false)
    expect(canPublishBranch(store,'b',branch,config.delivery)).toBe(false)
    expect(canPublishBranch(store,'b',next,config.delivery)).toBe(false)
    store.put(branchKey,'b',next)
    config.delivery.branchPrefix='different/'
    expect(matchesTaskBranch(store,'b',next)).toBe(true)
    expect(canPublishBranch(store,'b',next,config.delivery)).toBe(true)
    expect(matchesTaskBranch(store,'b',managedBranch('b','superagent/'))).toBe(false)
    expect(matchesTaskBranch(store,'b',managedBranch('b'))).toBe(false)
    for(const ref of ['main','--force','feature_2/topic','../'+next,branch+'/suffix'])expect(isDeliveryBranch(ref)).toBe(false)
  } finally { store.close() }
})
