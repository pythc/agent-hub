import { spawnSync } from 'node:child_process'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface GitProfile {
  source?: string
  commitName?: string
  commitEmail?: string
}

// Isolated checkouts have a clean .git/config and a temporary HOME. Resolve the
// selected project's identity on the host without copying hooks or credentials.
export function gitIdentity({source,commitName,commitEmail}:GitProfile) {
  const project=source && existsSync(join(source,'.git')) ? source : undefined
  const result=spawnSync('git',['config',...(project ? [] : ['--global','--includes']),
    '--null','--get-regexp','^(user|author|committer)\\.(name|email)$'],
    {cwd:project,encoding:'utf8',timeout:3000,maxBuffer:16384})
  const values=new Map<string,string>()
  if(result.status===0)for(const row of result.stdout.split('\0')){
    const match=/^((?:user|author|committer)\.(?:name|email))\n([^\x00-\x1f]+)$/.exec(row)
    if(match)values.set(match[1]!,match[2]!)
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
