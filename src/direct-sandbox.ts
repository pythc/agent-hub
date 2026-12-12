import { accessSync, constants, existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, resolve } from 'node:path'
import { workspaceGitPath } from '#roppo-harness'
import { rgPath } from '@vscode/ripgrep'
import type { FilesystemPathEntry, SandboxRuntimeConfig } from '@anthropic-ai/sandbox-runtime'

const require = createRequire(import.meta.url)
const canonical = (path: string) => existsSync(path) ? realpathSync(path) : resolve(path)
const linuxPty = '/usr/bin/script'
function literals(paths: string[]): FilesystemPathEntry[] {
  return [...new Set(paths.flatMap(path => [resolve(path),canonical(path)]))].map(path => ({path,literal:true}))
}

export function directSandboxCli() {
  return join(dirname(require.resolve('@anthropic-ai/sandbox-runtime')), 'cli.js')
}

function linuxSeccompHelper() {
  if (process.platform !== 'linux' || !['x64', 'arm64'].includes(process.arch)) return
  const helper = join(dirname(directSandboxCli()), '..', 'vendor', 'seccomp', process.arch, 'apply-seccomp')
  try {
    accessSync(helper, constants.R_OK | constants.X_OK)
    return realpathSync(helper)
  } catch {
    throw Error('The bundled Linux sandbox helper is missing or not executable. Reinstall Roppo dependencies.')
  }
}

export function directSandboxTempRoot() {
  // SRT places its Unix mux socket in TMPDIR. macOS limits socket paths to 103 bytes.
  // Use the real path so a scoped process can read its startup files without traversing the /tmp symlink.
  return process.platform === 'darwin' ? '/private/tmp' : tmpdir()
}

// Only the checkout's own private repository may be written. Never infer
// ownership from a task-controlled .git pointer or grant the common Git root.
export function workspaceGitWrites(state:string,cwd:string,common?:string) {
  if(!common)return []
  const root=canonical(state)
  if(![join(root,'assistant-workspaces'),join(root,'session-workspaces')].includes(dirname(cwd)) ||
     common!==workspaceGitPath(root,cwd) || canonical(common)!==common || canonical(cwd)!==cwd)return []
  // Detached HEAD/index, loose objects and (for an unborn checkout) local
  // branches and reflogs. Keep config, hooks and harness refs read-only.
  const admin=join(common,'worktrees',basename(cwd))
  const dirs=[admin,join(common,'objects'),join(common,'refs','heads'),join(common,'logs','refs','heads')]
  for(const dir of dirs){
    let existing=dir
    while(existing!==common && !lstatSync(existing,{throwIfNoEntry:false}))existing=dirname(existing)
    if(!lstatSync(existing).isDirectory() || canonical(existing)!==existing)
      throw Error('Private Git metadata path was replaced')
  }
  return dirs
}

export function directSandboxCommand(spec: {
  cwd: string
  command: string
  scratch: string
  privateState: string
  privatePaths?: string[]
  gitDirectory?: string
  attachments?: string[]
  latexResources?: {cache:string;network:boolean}
  interactive?: boolean
  localFileAccess?: boolean
}) {
  if (lstatSync(spec.cwd).isSymbolicLink()) throw Error('Sandbox workspace root was replaced with a symbolic link')
  const settings = join(spec.scratch, 'sandbox.json')
  const privatePaths = spec.privatePaths ?? []
  const workspace = canonical(spec.cwd)
  const scratch = canonical(spec.scratch)
  const gitWrites = workspaceGitWrites(spec.privateState,workspace,spec.gitDirectory)
  // SRT invokes this executable inside bubblewrap, where the package directory may be hidden.
  const applySeccomp = linuxSeccompHelper()
  const readOnly = [dirname(canonical(process.execPath)), ...(applySeccomp ? [applySeccomp] : []),
    ...(spec.attachments ?? []), ...(spec.gitDirectory ? [spec.gitDirectory] : [])]
  const selection = process.platform==='darwin' && !spec.localFileAccess
    ? spawnSync('/usr/bin/xcode-select',['--print-path'],{encoding:'utf8',env:{},timeout:2000}) : undefined
  const developerDir = selection?.status===0 ? selection.stdout.trim() : undefined
  const developerRoot = developerDir?.endsWith('/Contents/Developer') ? dirname(developerDir) : developerDir
  const developerBin = developerDir ? join(developerDir,'usr','bin') : undefined
  const systemReads = ['/System', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/dev', '/opt/homebrew',
    ...(developerRoot ? [developerRoot] : [])]
  let command = spec.command
  if (process.platform === 'linux' && spec.interactive) {
    if (!existsSync(linuxPty)) throw Error('The sandboxed Linux terminal requires script from util-linux.')
    // Bubblewrap starts a new session. Allocate its controlling PTY inside it.
    command = "exec " + linuxPty + " -qefc '" + command.replaceAll("'", "'\\''") + "' /dev/null"
  }
  const config: SandboxRuntimeConfig = {
    network: { allowedDomains: spec.latexResources?.network ? ['relay.fullyjustified.net','*.fullyjustified.net'] : [], deniedDomains: [],
      // Tectonic verifies the bundle relay's TLS chain through the macOS trust service.
      ...(process.platform==='darwin' && spec.latexResources?.network && {allowMachLookup:['com.apple.trustd.agent']}) },
    filesystem: {
      denyRead: literals([...(spec.localFileAccess ? [] : ['/']),spec.privateState,...privatePaths]),
      allowRead: literals([workspace,scratch,...readOnly,...(spec.latexResources ? [spec.latexResources.cache] : []),...(!spec.localFileAccess ? systemReads.filter(existsSync) : [])]),
      allowWrite: [
        ...literals([workspace,scratch,...(spec.latexResources?.network ? [spec.latexResources.cache] : [])]),
        ...gitWrites.map(path=>({path,literal:true as const})),
      ],
      denyWrite: literals([...privatePaths,...(applySeccomp ? [applySeccomp] : []),...(spec.attachments ?? [])]),
    },
    ripgrep: { command: rgPath },
    allowPty: spec.interactive === true,
    ...(applySeccomp && {seccomp:{applyPath:applySeccomp}}),
  }
  writeFileSync(settings, JSON.stringify(config), { mode: 0o600, flag: 'wx' })
  return { command: process.execPath, args: [directSandboxCli(),'--settings',settings,'-c',command],developerBin }
}
