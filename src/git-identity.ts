import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface GitIdentitySource {
  source?: string
  session?: string
}
interface GitProfile extends GitIdentitySource {
  commitName?: string
  commitEmail?: string
}

// Isolated checkouts have a clean .git/config and a temporary HOME. Resolve the
// selected project's identity on the host without copying hooks or credentials.
function readIdentity(values:Map<string,string>,args:string[],cwd?:string) {
  const result=spawnSync('git',['config',...args,
    '--null','--get-regexp','^(user|author|committer)\\.(name|email)$'],
    {cwd,encoding:'utf8',timeout:3000,maxBuffer:16384})
  if(result.status===0)for(const row of result.stdout.split('\0')){
    const match=/^((?:user|author|committer)\.(?:name|email))\n([^\x00-\x1f]+)$/.exec(row)
    if(match)values.set(match[1]!,match[2]!)
  }
}

export function gitIdentity({source,session,commitName,commitEmail}:GitProfile) {
  const values=new Map<string,string>()
  const project=source && existsSync(join(source,'.git')) ? source : undefined
  readIdentity(values,project ? [] : ['--global','--includes'],project)
  if(session && lstatSync(join(session,'.git'),{throwIfNoEntry:false})?.isDirectory()){
    // Do not follow gitdir redirects, symlinks or includes supplied by a task.
    const file=join(session,'.git','config')
    if(lstatSync(file,{throwIfNoEntry:false})?.isFile() && realpathSync(file)===file)
      readIdentity(values,['--no-includes','--file',file])
  }
  if(commitName)values.set('user.name',commitName)
  if(commitEmail)values.set('user.email',commitEmail)
  return values
}

export function prepareGitHome(scratch:string,profile:GitProfile) {
  const lines:string[]=[]
  for(const [key,value] of gitIdentity(profile)){
    const [section,field]=key.split('.')
    lines.push('['+section+']',field+' = '+JSON.stringify(value))
  }
  // Local settings in the working copy keep their normal precedence over HOME.
  if(lines.length)writeFileSync(join(scratch,'.gitconfig'),lines.join('\n')+'\n',{mode:0o600,flag:'wx'})
}
