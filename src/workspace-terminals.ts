import {childEnvironment} from './network/context.ts'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { TerminalSessions, type TerminalProcess, type TerminalScope } from '#roppo-harness'
import type { Config } from './config.ts'
import { ChatError } from './chat-errors.ts'
import { hostPrivateFiles } from './private-files.ts'
import { hostShellCommand, sandboxCommand, sandboxEnvironment } from '#roppo-harness'
import { directSandboxCommand, directSandboxTempRoot } from './direct-sandbox.ts'
import { linkedGitDirectory } from './work.ts'
import { prepareGitHome, type GitIdentitySource } from './git-identity.ts'
export type { TerminalScope } from '#roppo-harness'
function terminalDescendants(pid:number) {
  const table=execFileSync('/bin/ps',['-A','-o','pid=,ppid=,comm='],{encoding:'utf8',timeout:1000,maxBuffer:4*1024*1024})
  const children=new Map<number,{pid:number;name:string}[]>()
  for(const row of table.trim().split('\n')){
    const [child,parent,name]=row.trim().split(/\s+/,3)
    if(!Number(child)||!Number(parent)||!name)continue
    const list=children.get(Number(parent)) ?? []
    list.push({pid:Number(child),name})
    children.set(Number(parent),list)
  }
  const descendants=[...(children.get(pid) ?? [])]
  for(const child of descendants)descendants.push(...(children.get(child.pid) ?? []))
  return descendants
}
function endShell(pty: TerminalProcess) {
  // A foreground job has its own process group. Killing only the shell can leave it running.
  try {
    for(const child of terminalDescendants(pty.pid).reverse()){try{process.kill(child.pid,'SIGKILL')}catch{}}
  } catch {}
  pty.kill('SIGKILL')
}

// Record the rendered rows between shell execution and completion, even if
// no browser was attached. OSC is untrusted: this is only used for draft quotes.
function captureLastOutput(terminal:import('@xterm/headless').Terminal) {
  let start:{marker:import('@xterm/headless').IMarker;column:number}|undefined
  let result:{text:string;exitCode:number;truncated:boolean}|null=null
  terminal.parser.registerOscHandler(133, data=>{
    const buffer=terminal.buffer.active
    if(data==='C'){
      start?.marker.dispose()
      const marker=terminal.registerMarker()
      start=marker?{marker,column:buffer.cursorX}:undefined
      result=null
    }else if(start && /^D;\d{1,3}$/.test(data)){
      const {marker,column}=start
      start=undefined
      const end=buffer.baseY+buffer.cursorY
      const first=Math.max(0,marker.line,end-200)
      const rows:string[]=[]
      for(let i=first;i<=end;i++){
        const line=buffer.getLine(i)
        if(!line)continue
        if(i>first&&!line.isWrapped)rows.push('\n')
        rows.push(line.translateToString(true,i===marker.line?column:0,i===end?buffer.cursorX:undefined))
      }
      const text=rows.join('').trimEnd()
      result={text:text.slice(-4096),truncated:marker.isDisposed||first>marker.line||text.length>4096,exitCode:Number(data.slice(2))}
      marker.dispose()
    }
    return true
  })
  return ()=>result
}

export class WorkspaceTerminals extends TerminalSessions {
  get sandboxedEnabled() { return this.enabled && this.config.work.sandboxDriver!=='disabled' }
  constructor(private config: Config, current:(scope:TerminalScope)=>TerminalScope, enabled:boolean,
    gitSource?:(conversation:string,cwd:string)=>GitIdentitySource|undefined) {
    const require = createRequire(import.meta.url)
    super({
      screen(cols,rows) {
        const {Terminal} = require('@xterm/headless') as typeof import('@xterm/headless')
        const {SerializeAddon} = require('@xterm/addon-serialize') as typeof import('@xterm/addon-serialize')
        const terminal = new Terminal({cols,rows,scrollback:600,allowProposedApi:true,logLevel:'off'})
        const addon = new SerializeAddon()
        terminal.loadAddon(addon)
        return {terminal,lastOutput:captureLastOutput(terminal),serialize:()=>addon.serialize({scrollback:300})}
      },
      spawn(command,args,options) {
        return (require('node-pty') as typeof import('node-pty')).spawn(command,args,options)
      },
      available:scope=>scope.localCommands ?? config.work.sandboxDriver!=='disabled',
      temporaryDirectory:scope=>scope.commandMode==='srt' ? directSandboxTempRoot() : undefined,
      network:()=>config.work.network, kill:endShell,
      resized(scope,pty) {
        if (scope.commandMode!=='srt' || process.platform!=='linux') return
        // The inner PTY lives in a different session and needs the window change relayed.
        try {
          const relay=terminalDescendants(pty.pid).find(child=>child.name==='script')
          if(relay)process.kill(relay.pid,'SIGWINCH')
        } catch {}
      },
      error:(code,message,status)=>new ChatError(code,message,status),
      launch(scope,scratch,network,shell,isZsh,isBash) {
        const command = 'exec ' + shell + (isZsh ? ' -d' : isBash ? ' --noprofile --rcfile "$HOME/.bashrc"' : '') + ' -i'
        if (scope.localCommands !== undefined && (!scope.localCommands || !network || !config.work.network))
          throw new ChatError('terminal_unavailable', 'Host terminals require a writable, network-enabled workspace.',403)
        if (scope.localCommands && scope.sandbox==='workspace-write')
          prepareGitHome(scratch,{...gitSource?.(scope.conversation,scope.cwd),...config.delivery})
        const launch: ReturnType<typeof sandboxCommand> = scope.commandMode==='srt'
          ? directSandboxCommand({cwd:scope.cwd,scratch,command,interactive:true,privateState:config.stateDir,
              localFileAccess:!scope.taskId || scope.localFileAccess, privatePaths:hostPrivateFiles(),
              gitDirectory:linkedGitDirectory(scope.cwd)})
          : scope.localCommands ? hostShellCommand(command) : sandboxCommand({
          sandboxDriver: config.work.sandboxDriver === 'codex' && process.platform === 'darwin' ? 'seatbelt' : config.work.sandboxDriver,
          codex:config.codex,cwd:scope.cwd,scratch,sandbox:scope.sandbox,network,interactive:true,
          privateState:config.stateDir,privatePaths:hostPrivateFiles(),gitDirectory:linkedGitDirectory(scope.cwd),command })
        const allow=network && scope.commandMode!=='srt'
        const env=sandboxEnvironment(scratch, launch.developerBin, allow, scope.localCommands ? scope.cwd : undefined)
        return {...launch, env:allow ? childEnvironment(env) : env}
      }
    }, current, enabled)
  }
}
