import { createHash, randomUUID } from 'node:crypto'
import {
  closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync,
  readSync, readdirSync, realpathSync, rmSync, writeFileSync
} from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { snapshot, type Restore, type Snapshot } from './schema.ts'
import { ResearchError, type ResearchStore } from './store.ts'

type FileInfo = Snapshot['files'][number]
const chunkSize = 1024 * 1024

// Only the operator CLI sees source paths. The host supplies a stable private staging directory.
function directory(root: string) {
  if (!isAbsolute(root) || !lstatSync(root).isDirectory())
    throw new ResearchError('Expected an absolute path to a real directory')
  return realpathSync(root)
}

function partsOf(path: string) {
  const parts = path.split('/')
  if (parts.some(p => !p || p === '.' || p === '..' || /[\\:\x00-\x1f]/.test(p) || /[. ]$/.test(p) ||
    p.toLowerCase() === '.git' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(p)))
    throw new ResearchError('Expected a portable relative file path')
  return parts
}

function checked(input: unknown) {
  const data = snapshot.parse(input)
  const paths = new Set<string>()
  for (const file of data.files) {
    const key = partsOf(file.path).join('/').normalize('NFC').toLowerCase()
    if (paths.has(key)) throw new ResearchError('Duplicate artifact path')
    paths.add(key)
  }
  for (const path of paths) {
    const parts = path.split('/')
    while (parts.length > 1) {
      parts.pop()
      if (paths.has(parts.join('/'))) throw new ResearchError('File and directory overlap')
    }
  }
  return data
}

function digest(root: string, path: string, consume?: (block: Buffer, index: number) => void) {
  const parts = partsOf(path)
  let file = root
  for (const [index,part] of parts.entries()) {
    file = join(file,part)
    const stat = lstatSync(file)
    if (index < parts.length-1 ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
      throw new ResearchError('Expected ordinary files and directories without links')
  }
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const before = fstatSync(fd,{bigint:true})
    if (!before.isFile() || before.nlink !== 1n) throw new ResearchError('Unexpected artifact type')
    const hash = createHash('sha256')
    const buffer = Buffer.allocUnsafe(chunkSize)
    let bytes = 0, part = 0
    for (;;) {
      const size = readSync(fd,buffer)
      if (!size) break
      const block = buffer.subarray(0,size)
      hash.update(block)
      consume?.(block,part++)
      bytes += size
    }
    const after = fstatSync(fd,{bigint:true})
    if (before.ctimeNs !== after.ctimeNs || before.size !== BigInt(bytes))
      throw new ResearchError('File changed during capture')
    return { bytes, sha256: hash.digest('hex') }
  } finally { closeSync(fd) }
}

function match(file: FileInfo, actual: {bytes:number,sha256:string}) {
  if (file.bytes !== actual.bytes || file.sha256 !== actual.sha256)
    throw new ResearchError('Artifact integrity mismatch: ' + file.path)
}

export function makeManifest(source: string, version_ref: string, entries: string[]) {
  const root = directory(source)
  return checked({ request_id: randomUUID(), version_ref, label: version_ref,
    files: entries.map(entry => {
      const pos = entry.indexOf('=')
      if (pos < 1) throw new ResearchError('Use role=relative/path')
      const path = entry.slice(pos+1)
      return { path, role: entry.slice(0,pos), ...digest(root,path) }
    })
  })
}

export function stage(store: ResearchStore, source: string, input: unknown) {
  const manifest = checked(input)
  const root = directory(source)
  return store.stage(manifest, id => {
    const insert = store.db.prepare('INSERT INTO chunks(snapshot,file,part,content) VALUES (?,?,?,?)')
    manifest.files.forEach((file,index) => {
      const actual = digest(root,file.path,(block,part) => insert.run(id,index,part,block))
      match(file,actual)
    })
  })
}

function materialize(store: ResearchStore, id: string, files: FileInfo[], root: string) {
  const select = store.db.prepare('SELECT part,content FROM chunks WHERE snapshot=? AND file=? ORDER BY part')
  files.forEach((file,index) => {
    const path = join(root,file.path)
    mkdirSync(dirname(path),{recursive:true,mode:0o700})
    const fd = openSync(path,'wx',0o600)
    try {
      let bytes = 0, part = 0
      for (const row of select.iterate(id,index)) {
        const block = row.content as Uint8Array
        bytes += block.byteLength
        if (row.part !== part++ || bytes > file.bytes) throw new ResearchError('Invalid artifact chunks')
        writeFileSync(fd,block)
      }
      fsyncSync(fd)
    } finally { closeSync(fd) }
  })
}

export function verify(root: string, input: unknown) {
  const manifest = checked(input)
  const base = directory(root)
  for (const file of manifest.files) match(file,digest(base,file.path))
  return { verified: manifest.files.length, bytes: manifest.files.reduce((n,f)=>n+f.bytes,0) }
}

// A dedicated operator-owned destination. Never merge into a working tree or replace an existing file.
// The receipt is written last. A crashed/incomplete export can only be retried under a fresh key.
export function restoreFiles(store: ResearchStore, target: string, request: Restore) {
  const {id,manifest: raw} = store.snapshotFor(request.candidate_id)
  const manifest = checked(raw)
  const key = createHash('sha256').update(store.project.id + '/' + request.request_id).digest('hex')
  const dir = join(directory(target),'delivery-'+key)
  const files = join(dir,'files')
  const receipt = join(dir,'receipt.json')
  const body = JSON.stringify({ project_id:store.project.id, request_id:request.request_id,
    candidate_id:request.candidate_id, snapshot_id:id, manifest })
  let created = false
  try {
    try {
      mkdirSync(dir,{mode:0o700})
      created = true
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
    if (created) {
      mkdirSync(files,{mode:0o700})
      materialize(store,id,manifest.files,files)
    } else {
      if (!lstatSync(dir).isDirectory() || !lstatSync(receipt).isFile() || readFileSync(receipt,'utf8') !== body)
        throw new ResearchError('Conflicting or incomplete delivery. Inspect it before choosing a new request ID.')
      const actual = readdirSync(directory(files),{recursive:true,withFileTypes:true})
      if (actual.filter(entry=>!entry.isDirectory()).length !== manifest.files.length)
        throw new ResearchError('Unexpected files in existing delivery')
    }
    const result = verify(files,manifest)
    if (created) writeFileSync(receipt,body,{flag:'wx',mode:0o600,flush:true})
    return { ...request, replayed:!created, ...result, snapshot_id:id, version_ref:manifest.version_ref, directory:files }
  } catch (error) {
    if (created) rmSync(dir,{recursive:true,force:true})
    if (error instanceof ResearchError) throw error
    throw new ResearchError('Delivery could not be verified. Check files, request ID and destination.')
  }
}
