import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants, existsSync, realpathSync } from 'node:fs'
import { cp, link, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, LC_ALL:'C',
  GIT_CONFIG_NOSYSTEM:'1', GIT_CONFIG_GLOBAL:'/dev/null', GIT_ATTR_NOSYSTEM:'1',
  GIT_AUTHOR_NAME:'Harness', GIT_AUTHOR_EMAIL:'workspace@localhost', GIT_COMMITTER_NAME:'Harness',
  GIT_COMMITTER_EMAIL:'workspace@localhost', GIT_TERMINAL_PROMPT:'0', GIT_NO_REPLACE_OBJECTS:'1',
  GIT_AUTHOR_DATE:'2000-01-01T00:00:00Z', GIT_COMMITTER_DATE:'2000-01-01T00:00:00Z' }
async function git(cwd:string, args:string[], signal?:AbortSignal, extra:NodeJS.ProcessEnv={}) {
  return (await execute('git',['-c','core.hooksPath=/dev/null','-c','init.templateDir=','-c','core.fsmonitor=false',
    '-c','gc.auto=0','-c','commit.gpgSign=false',...args],
    {cwd,signal,env:{...env,...extra},encoding:'utf8',maxBuffer:16*1024*1024})).stdout
}
export const workspaceKey=(value:string)=>createHash('sha256').update(value).digest('hex')
export interface WorkspaceSelection {
  path:string
  to:string
  sourceRevision:string
  targetRevision:string
  submitted:string
  /** A named set of frozen files, not the writer's final submission. */
  snapshot?:true
}
export interface WorkspaceVersion { id:string; head:string|null; index:string; tree:string; commit:string; intent?:string; git:boolean; emptyDirs:string[] }
export type WorkspaceCopy=(source:string, emptyDestination:string, signal:AbortSignal)=>Promise<void>
const versionRef='refs/harness/visible'
const isId=(id:string)=>/^[a-f0-9]{64}$/.test(id)
const diffOptions=['--no-renames','--no-ext-diff','--no-textconv','--no-color']
const objectId=(value:string)=>/^([a-f0-9]{40}|[a-f0-9]{64})$/.test(value)
function versionId({git,head,index,tree,emptyDirs,intent}:Omit<WorkspaceVersion,'id'|'commit'>){
  return workspaceKey(JSON.stringify([git,head,index,tree,emptyDirs,...(intent?[intent]:[])]))
}
function rawEntries(raw:string){
  const fields=raw.split('\0'),dirs=new Set<string>()
  const entries=[]
  for(let i=0;i+1<fields.length;i+=2){
    const line=fields[i]!,path=fields[i+1]!
    const match=/^:(\d{6}) (\d{6}) ([0-9a-f]+) ([0-9a-f]+) ([A-Z])$/.exec(line)
    if(!match || !path)throw Error('Unexpected workspace comparison')
    for(let j=path.indexOf('/');j>=0;j=path.indexOf('/',j+1))dirs.add(path.slice(0,j))
    entries.push({path,raw:line,status:match[5]!,oldId:match[3]!,newId:match[4]!,
      regular:!path.includes('\uFFFD') && [match[1]!,match[2]!].every(mode=>/^(000000|100644|100755)$/.test(mode))})
  }
  for(const file of entries)if(dirs.has(file.path))file.regular=false
  return entries
}
// If a file became a directory, Git lists the old file and each new child.
// Adding a child alone would first have to delete that unselected file.
function directoryConflicts(entries:ReturnType<typeof rawEntries>){
  const parents=new Set(entries.filter(e=>!e.regular).map(e=>e.path))
  return (path:string)=>{
    if(!parents.size)return false
    for(let i=path.indexOf('/');i>=0;i=path.indexOf('/',i+1))if(parents.has(path.slice(0,i)))return true
    return false
  }
}
const clone=(from:string,to:string)=>cp(from,to,{recursive:true,mode:constants.COPYFILE_FICLONE,errorOnExist:true,force:false,verbatimSymlinks:true})
async function emptyDirs(root:string,relative='',result:string[]=[]):Promise<string[]> {
  const entries=(await readdir(join(root,relative),{withFileTypes:true})).filter(e=>e.name!=='.git')
  if(relative && !entries.length)result.push(relative)
  for(const entry of entries)if(entry.isDirectory())await emptyDirs(root,join(relative,entry.name),result)
  return result
}
export function workspaceGitPath(state:string,cwd:string) {
  return cwd.startsWith(join(state,'workspace-integrations')+'/') ? cwd+'.git' : join(state,'workspace-git',workspaceKey(cwd))
}
/** Only the trusted capture callback reads live repository metadata. All other Git
 * processes operate on sanitized repos, never a project's mutable config or hooks. */
export class WorkspaceGit {
  readonly versions:string
  constructor(readonly state:string, private copy:WorkspaceCopy,session:string) {this.versions=join(state,'workspace-versions',workspaceKey(session))}
  async version(id:string):Promise<WorkspaceVersion>{
    if(!isId(id))throw Error('Invalid workspace checkpoint')
    return JSON.parse(await readFile(join(this.versions,id,'version.json'),'utf8'))
  }
  async assertDirectory(version:WorkspaceVersion,folder:string,expected:WorkspaceVersion,signal:AbortSignal){
    const entry=await git(this.versions,['--git-dir='+this.repo(version),'--literal-pathspecs',
      'ls-tree','-d','-z',version.tree,'--',folder],signal)
    if(!entry.startsWith('040000 tree '+expected.tree+'\t'))
      throw Error('The project copy excluded shared files. Choose a visible folder and visible paths.')
  }
  async inherit(from:WorkspaceGit,id:string){
    const version=await from.version(id)
    await mkdir(this.versions,{recursive:true,mode:0o700})
    const target=join(this.versions,id)
    if(!existsSync(target)){
      const area=await mkdtemp(join(this.versions,'.inherit-'))
      try{
        await clone(join(from.versions,id),join(area,'version'))
        try{await rename(join(area,'version'),target)}catch(error){if(!existsSync(target))throw error}
      }finally{await rm(area,{recursive:true,force:true})}
    }
    return version
  }
  repo(version:WorkspaceVersion) {return join(this.versions,version.id,'repo')}
  async changes(base:string,submitted:WorkspaceVersion,signal:AbortSignal) {
    const before=await this.version(base)
    const result=await git(this.state,['--git-dir='+this.repo(submitted),'diff','--no-renames','--no-ext-diff',
      '--no-textconv','--name-status','-z',before.tree,submitted.tree,'--'],signal,
      {GIT_ALTERNATE_OBJECT_DIRECTORIES:join(this.repo(before),'objects')})
    const fields=result.split('\0')
    const files:{path:string;status:string}[]=[]
    for(let i=0;i+1<fields.length;i+=2)files.push({path:fields[i+1]!,status:fields[i]!})
    return files
  }
  /** Verify the content-addressed manifest before using its trees, even after
   * an interrupted restore. Never accept a client-supplied ref or loose object. */
  async sealed(id:string){
    if(!isId(id))throw Error('Invalid workspace checkpoint')
    const dir=join(this.versions,id),repo=join(dir,'repo')
    if(realpathSync(repo)!==repo || realpathSync(join(dir,'version.json'))!==join(dir,'version.json'))
      throw Error('Workspace snapshot is unavailable')
    const value=await this.version(id)
    if(value.id!==id || versionId(value)!==id || !objectId(value.tree) || !objectId(value.index) ||
      !objectId(value.commit) || value.head!==null&&!objectId(value.head))
      throw Error('Workspace snapshot is unavailable')
    return value
  }
  /** A branch can be published before its first checkout. Check the refs it
   * will need in the independent repository, not through the parent's pool. */
  async checkedSeed(id:string,signal:AbortSignal){
    const version=await this.sealed(id),repo=this.repo(version)
    const refs=[version.commit+'^{tree}',version.index+'^{tree}',...(version.head?[version.head+'^{commit}']:[])]
    const actual=await git(this.state,['--git-dir='+repo,'rev-parse',...refs],signal)
    if(actual.trim()!==[version.tree,version.index,...(version.head?[version.head]:[])].join('\n'))
      throw Error('Workspace snapshot is incomplete')
    if(version.intent)await this.intentPaths(version)
    return version
  }
  private async intentPaths(version:WorkspaceVersion){
    if(!version.intent)return
    const bytes=await readFile(join(this.repo(version),'info','workspace-intent'))
    if(createHash('sha256').update(bytes).digest('hex')!==version.intent)throw Error('Staged file intent is unavailable')
    return new Set(bytes.toString('utf8').split('\0'))
  }
  private async comparison(before:string,after:string,signal:AbortSignal) {
    const [base,target]=await Promise.all([this.sealed(before),this.sealed(after)])
    const repo=this.repo(target)
    const options={GIT_ALTERNATE_OBJECT_DIRECTORIES:join(this.repo(base),'objects')}
    const diff=(args:string[],paths:string[]=[])=>git(this.state,
      ['--literal-pathspecs','--git-dir='+repo,'diff',...diffOptions,...args,base.tree,target.tree,'--',...paths],signal,options)
    const entries=rawEntries(await diff(['--raw','--no-abbrev','-z']))
    return {base,target,diff,entries}
  }
  /** Only regular files are eligible for review or restoration. A pathspec that
   * changed from file to directory could otherwise address its descendants. */
  async review(before:string,after:string,signal:AbortSignal){
    const {entries,base,target}=await this.comparison(before,after,signal)
    const blocked=directoryConflicts(entries)
    const [left,right]=await Promise.all([this.intentPaths(base),this.intentPaths(target)])
    // Return symmetric facts so reversing a checked path never loses the
    // restriction. Each applies only in one direction of the comparison.
    return entries.map(({path,status,regular})=>({path,status,regular,
      ...(regular && blocked(path) && {needsDirectory:true as const}),
      ...(regular && (status==='D'?left:status==='A'?right:undefined)?.has(path) && {intentToAdd:true as const})}))
  }
  async reviewFile(before:string,after:string,path:string,signal:AbortSignal){
    const {entries,diff,base,target}=await this.comparison(before,after,signal)
    const file=entries.find(entry=>entry.path===path && entry.regular)
    if(!file)throw Error('Workspace change is unavailable')
    for(const [version,id] of [[base,file.oldId],[target,file.newId]] as const){
      if(!/^0+$/.test(id) && Number(await git(this.state,['--git-dir='+this.repo(version),'cat-file','-s',id],signal))>512*1024)
        return {reason:'large' as const}
    }
    const text=await diff(['--unified=3'],[path])
    if(/^Binary files /m.test(text)||text.includes('\uFFFD')||text.includes('\0'))return {reason:'binary' as const}
    return text.length>1024*1024 || text.split('\n',10_001).length>10_000 ? {reason:'large' as const} : {text}
  }
  /** Build a third, independent snapshot from two sealed trees. The binary delta
   * is applied solely to a scratch index in a private clone. Neither workspace,
   * the user's index nor either input version is ever checked out or rewritten. */
  async inheritSelection(from:WorkspaceGit,onto:string,source:string,paths:string[],signal:AbortSignal){
    if(paths.length<1 || paths.length>100 || new Set(paths).size!==paths.length)
      throw Error('Choose distinct files to restore')
    const {base,diff,entries}=await from.comparison(onto,source,signal)
    const wanted=new Set(paths)
    const chosen=entries.filter(e=>wanted.has(e.path) && e.regular)
    if(chosen.length!==wanted.size)throw Error('Workspace selection is unavailable')
    const blocked=directoryConflicts(entries)
    if(chosen.some(e=>e.status==='A' && blocked(e.path)))throw Error('Cannot remove an unselected parent file')
    const staged=await from.intentPaths(base)
    if(staged && chosen.some(e=>e.status==='D' && staged.has(e.path)))throw Error('Cannot remove an intent-to-add path')
    await mkdir(this.versions,{recursive:true,mode:0o700})
    const area=await mkdtemp(join(this.versions,'.selection-'))
    try{
      const repo=join(area,'repo'),patch=join(area,'selection.patch')
      const run=(args:string[])=>git(area,['--git-dir='+repo,...args],signal)
      await diff(['--binary','--full-index','--output='+patch],paths)
      await clone(from.repo(base),repo)
      await run(['read-tree',base.tree])
      await run(['apply','--binary','--cached','--whitespace=nowarn',patch])
      const tree=(await run(['write-tree'])).trim()
      const actual=rawEntries(await run(['diff',...diffOptions,'--raw','--no-abbrev','-z',base.tree,tree,'--']))
      if(actual.length!==chosen.length || chosen.some((e,i)=>e.path!==actual[i]?.path || e.raw!==actual[i]?.raw))
        throw Error('File selection does not match the preview')
      const commit=(await run(['commit-tree',tree,'-m','Visible workspace'])).trim()
      await run(['update-ref',versionRef,commit])
      await rm(patch)
      await rm(join(repo,'index'),{force:true})
      const emptyDirs=base.emptyDirs.filter(dir=>!paths.some(path=>path===dir || path.startsWith(dir+'/') || dir.startsWith(path+'/')))
      const merged={...base,tree,commit,emptyDirs}
      merged.id=versionId(merged)
      await this.storeVersion(area,merged)
      return this.checkedSeed(merged.id,signal)
    }finally{await rm(area,{recursive:true,force:true})}
  }
  private async shareObjects(repo:string){
    // Only sealed versions hardlink objects. Editable checkouts always get independent
    // files (copy-on-write where available), so a task cannot corrupt another version.
    const objects=join(repo,'objects'),pool=join(this.versions,'object-pool')
    for(const dir of await readdir(objects)){
      if(dir!=='pack' && !/^[0-9a-f]{2}$/.test(dir))continue
      await mkdir(join(pool,dir),{recursive:true,mode:0o700})
      for(const name of await readdir(join(objects,dir))){
        const file=join(objects,dir,name),shared=join(pool,dir,name)
        try{await link(file,shared)}catch(error){
          const code=(error as NodeJS.ErrnoException).code
          if(code==='EPERM'||code==='ENOTSUP')return
          if(code!=='EEXIST')throw error
          const temp=file+'.'+randomUUID()
          try{await link(shared,temp)}catch(error){
            if(['EMLINK','EPERM','ENOTSUP'].includes((error as NodeJS.ErrnoException).code??''))continue
            throw error
          }
          await rename(temp,file)
        }
      }
    }
  }
  async capture(source:string|null,signal:AbortSignal):Promise<WorkspaceVersion>{
    await mkdir(this.versions,{recursive:true,mode:0o700})
    const temp=await mkdtemp(join(this.versions,'.capture-'))
    const files=join(temp,'files')
    try {
      await mkdir(files)
      if(source!==null)await this.copy(source,files,signal)
      signal.throwIfAborted()
      const hasGit=existsSync(join(files,'.git'))
      if(!hasGit)await git(files,['init','-q'],signal)
      const rawAttributes=join(files,'.git','info','attributes')
      await mkdir(dirname(rawAttributes),{recursive:true})
      await writeFile(rawAttributes,'* -text -crlf -ident -filter -working-tree-encoding !eol\n')
      const head=(await git(files,['rev-parse','--verify','--quiet','HEAD'],signal).catch(error=>{
        if(error.code!==1)throw error
        return ''
      })).trim()||null
      const index=(await git(files,['write-tree'],signal)).trim()
      // A clean copy of the index is retained by its own ref; add never touches the source.
      await git(files,['add','-A','-f','--','.'],signal)
      const tree=(await git(files,['write-tree'],signal)).trim()
      const commit=(await git(files,['commit-tree',tree,'-m','Visible workspace'],signal)).trim()
      await git(files,['update-ref',versionRef,commit],signal)
      await git(files,['update-ref','refs/harness/index',index],signal)
      const dirs=hasGit?[]:(await emptyDirs(files)).sort()
      const intentFile=join(files,'.git','info','workspace-intent')
      const intent=existsSync(intentFile)?createHash('sha256').update(await readFile(intentFile)).digest('hex'):undefined
      const id=versionId({git:hasGit,head,index,tree,emptyDirs:dirs,intent})
      if(existsSync(join(this.versions,id,'version.json')))return this.version(id)
      const record:WorkspaceVersion={id,head,index,tree,commit,intent,git:hasGit,emptyDirs:dirs}
      const repo=join(temp,'repo')
      await rename(join(files,'.git'),repo)
      await rm(files,{recursive:true,force:true})
      await rm(join(repo,'index'),{force:true})
      await git(temp,['--git-dir='+repo,'config','core.bare','true'],signal)
      await this.storeVersion(temp,record)
      return record
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  private async storeVersion(temp:string,record:WorkspaceVersion){
    await this.shareObjects(join(temp,'repo'))
    await writeFile(join(temp,'version.json'),JSON.stringify(record),{mode:0o600})
    const target=join(this.versions,record.id)
    try{await rename(temp,target)}catch(error){if(!existsSync(join(target,'version.json')))throw error}
  }
  async checkout(version:WorkspaceVersion,cwd:string,signal:AbortSignal){
    signal.throwIfAborted()
    await mkdir(dirname(cwd),{recursive:true,mode:0o700})
    if(existsSync(cwd) && (realpathSync(cwd)!==cwd || (await readdir(cwd)).length))throw Error('Workspace destination is occupied')
    if(!version.git) {
      await mkdir(cwd,{recursive:true,mode:0o700})
      await this.writeTree(this.repo(version),cwd,version.tree,signal)
      for(const dir of version.emptyDirs)await mkdir(join(cwd,dir),{recursive:true})
      return
    }
    // Git resolves this checkout's index and refs in a private repository.
    // Command permissions remain the host runner's responsibility.
    const common=workspaceGitPath(this.state,cwd)
    await mkdir(dirname(common),{recursive:true,mode:0o700})
    await clone(this.repo(version),common)
    // A repository without a first commit has no branch reflogs yet. Create
    // their parent before a sandbox mounts just the private heads directory.
    await mkdir(join(common,'logs','refs','heads'),{recursive:true})
    await git(this.state,['--git-dir='+common,'worktree','add','--quiet','--detach','--no-checkout',cwd,version.head??version.commit],signal)
    await git(cwd,['read-tree','--reset','-u',version.tree],signal)
    await git(cwd,['read-tree',version.index],signal)
    if(version.intent)await git(cwd,['--literal-pathspecs','add','-N','--pathspec-from-file='+join(common,'info','workspace-intent'),'--pathspec-file-nul'],signal)
    await rm(join(common,'info','attributes'),{force:true})
    if(!version.head)await git(cwd,['symbolic-ref','HEAD','refs/heads/workspace-unborn'],signal)
  }
  async readonlyCheckout(version:WorkspaceVersion,cwd:string,signal:AbortSignal){
    await this.writeTree(this.repo(version),cwd,version.tree,signal)
    for(const dir of version.emptyDirs)await mkdir(join(cwd,dir),{recursive:true})
    if(version.git){
      const local=join(cwd,'.git')
      await clone(this.repo(version),local)
      await git(cwd,['--git-dir='+local,'config','core.bare','false'],signal)
      await git(cwd,['read-tree',version.index],signal)
      if(version.intent)await git(cwd,['--literal-pathspecs','add','-N','--pathspec-from-file='+join(local,'info','workspace-intent'),'--pathspec-file-nul'],signal)
    }
  }
  async writeTree(repo:string,cwd:string,tree:string,signal:AbortSignal) {
    const temp=await mkdtemp(join(tmpdir(),'roppo-workspace-index-'))
    const index=join(temp,'index')
    try {
      await git(cwd,['read-tree','--reset','-u',tree],signal,{GIT_DIR:repo,GIT_WORK_TREE:cwd,GIT_INDEX_FILE:index})
    } finally {await rm(temp,{recursive:true,force:true})}
  }
  async merge(base:WorkspaceVersion,target:WorkspaceVersion,change:WorkspaceVersion,area:string,signal:AbortSignal,selection?:WorkspaceSelection){
    const repo=join(area,'repo')
    await clone(this.repo(target),repo)
    const run=(args:string[])=>git(area,['--git-dir='+repo,...args],signal)
    for(const version of [base,change])await run(['-c','protocol.file.allow=always','fetch','-q','--no-tags',this.repo(version),versionRef])
    if(selection){
      // Construct the proposed tree from the parent's tree plus exactly one pinned blob.
      // This private index is never the project's staging area.
      const {path,to,sourceRevision,targetRevision,submitted}=selection
      if(change.id!==submitted)throw Error('Submitted version changed')
      const blob=async(tree:string,name:string,expected:string)=>{
        if(!name || /[\\\0]/.test(name) || name.split('/').some(part=>!part || ['.','..','.git'].includes(part.toLowerCase())))
          throw Error('Invalid selection path')
        const entry=await run(['--literal-pathspecs','ls-tree','-z',tree,'--',name])
        if(!entry && expected==='new')return
        const match=/^(100644|100755) blob ([a-f0-9]+)\t/.exec(entry)
        if(!match || entry.slice(match[0].length)!==name+'\0')throw Error('Expected a regular file at the selected revision')
        const data=await execute('git',['--git-dir='+repo,'cat-file','blob',match[2]!],
          {cwd:area,env,signal,encoding:'buffer',maxBuffer:16*1024*1024})
        if(createHash('sha256').update(data.stdout).digest('hex')!==expected)throw Error('Selected file revision changed')
        return {mode:match[1]!,oid:match[2]!}
      }
      const source=await blob(change.tree,path,sourceRevision)
      if(!source)throw Error('Missing selected source')
      const prior=await blob(target.tree,to,targetRevision)
      await run(['read-tree',target.tree])
      await run(['update-index','--add','--cacheinfo',prior?.mode??source.mode,source.oid,to])
      const tree=(await run(['write-tree'])).trim()
      const diff=await run(['diff','--no-renames','--name-only','-z',target.tree,tree,'--'])
      if(diff && diff!==to+'\0')throw Error('Selection would change additional paths')
      return {repo,tree,conflicted:false,conflicts:[] as string[]}
    }
    const anchored=async(version:WorkspaceVersion)=>(await run(['commit-tree',version.tree,'-p',base.commit,'-m','Workspace delta'])).trim()
    const ours=await anchored(target),theirs=await anchored(change)
    try {
      const output=await run(['merge-tree','--write-tree','--name-only','-z',ours,theirs])
      return {repo,tree:output.split('\0')[0]!,conflicted:false,conflicts:[] as string[]}
    }catch(error){
      const e=error as {code?:number;stdout?:string}
      if(e.code!==1)throw error
      const [tree,...conflicts]=(e.stdout??'').split('\0\0')[0]!.split('\0')
      return {repo,tree:tree!,conflicted:true,conflicts}
    }
  }
  async verifiedTree(repo:string,before:string,merged:string,checked:WorkspaceVersion,signal:AbortSignal){
    if(checked.tree===merged)return true
    const run=(args:string[])=>git(dirname(repo),['--git-dir='+repo,...args],signal)
    await run(['-c','protocol.file.allow=always','fetch','-q','--no-tags',this.repo(checked),versionRef])
    // Build output may add files. Changes to candidate inputs or resurrection of a
    // deliberately removed file would mean the test exercised different code.
    if(await run(['diff','--no-renames','--name-only','-z','--diff-filter=DMT',merged,checked.tree]))return false
    const removed=new Set((await run(['diff','--no-renames','--name-only','-z','--diff-filter=D',before,merged])).split('\0').filter(Boolean))
    return !(await run(['diff','--no-renames','--name-only','-z','--diff-filter=A',merged,checked.tree])).split('\0').some(path=>removed.has(path))
  }
  async publish(repo:string,cwd:string,before:string,after:string,guard:()=>void|Promise<void>,signal:AbortSignal){
    if(before===after){await guard();return}
    const patch=join(dirname(repo),'publish.patch')
    await git(dirname(repo),['--git-dir='+repo,'diff','--binary','--full-index','--no-ext-diff','--no-textconv',
      '--no-renames','--output='+patch,before,after,'--'],signal)
    const settings={GIT_DIR:repo,GIT_WORK_TREE:cwd}
    await git(cwd,['apply','--check','--binary',patch],signal,settings)
    await guard()
    // Once publication starts, caller cancellation must not interrupt the filesystem write.
    await git(cwd,['apply','--binary','--whitespace=nowarn',patch],undefined,settings)
  }
}
