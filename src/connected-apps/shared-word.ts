import { randomUUID } from 'node:crypto'
import { lstatSync, readdirSync, realpathSync, rmdirSync, unlinkSync } from 'node:fs'
import { mkdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { ToolNotExecutedError } from '#roppo-harness'
import type { Runtime } from '../runtime.ts'
import type { Store } from '../store.ts'
import { stableDigest } from '../sources.ts'

export type SharedWord = {
  path: string
  conversationId: string
  state?: 'pending'
  revision?: string
  priorTextRevisions?: string[]
}
export const sharedWordRecord = 'shared-word-copy'
const queues = new Map<string, Promise<void>>()
const creating = new Set<{ store: Store; conversationId: string }>()
const uuidPattern = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/

export function sharedWordBusy(path: string) { return queues.has(path) }

export function creatingSharedWord(store: Store, conversations: ReadonlySet<string>) {
  return [...creating].some(item => item.store === store && conversations.has(item.conversationId))
}

// The deletion ledger needs only the opaque directory, never the user's filename.
export function sharedWordDirectory(stateDir: string, id: string, row: SharedWord) {
  if (typeof row?.path !== 'string' || stableDigest(row.path) !== id) return
  const uuid = basename(dirname(row.path)), name = basename(row.path)
  if (!uuidPattern.test(uuid) || !name.endsWith('-shared.docx')) return
  if (row.path !== join(realpathSync(stateDir), 'shared-word', uuid, name)) return
  return join(stateDir, 'shared-word', uuid)
}

export function isSharedWordDirectory(stateDir: string, directory: string) {
  return directory === join(stateDir, 'shared-word', basename(directory)) && uuidPattern.test(basename(directory))
}

export function sharedWordDirectoryAbsent(stateDir: string, directory: string) {
  return isSharedWordDirectory(stateDir,directory) &&
    !lstatSync(join(stateDir,'shared-word'), {throwIfNoEntry:false})?.isSymbolicLink() &&
    !lstatSync(directory, {throwIfNoEntry:false})
}

// Only unlink the registered copy and its atomic-save remnants. A directory
// unexpectedly reused for other files must never be removed recursively.
export function removeSharedWordDirectory(stateDir: string, directory: string, copy: string) {
  const root = join(stateDir, 'shared-word')
  if (!isSharedWordDirectory(stateDir,directory) ||
      dirname(copy) !== join(realpathSync(stateDir), 'shared-word', basename(directory)) ||
      lstatSync(root, {throwIfNoEntry:false})?.isSymbolicLink())
    throw Error('Shared Word directory changed')
  const info = lstatSync(directory, {throwIfNoEntry:false})
  if (!info) return
  if (!info.isDirectory() || sharedWordBusy(copy)) throw Error('Shared Word directory unavailable')
  const files = readdirSync(directory, {withFileTypes:true})
  if (files.some(f => !f.isFile() || (f.name !== basename(copy) &&
      !(f.name.endsWith('.tmp') && uuidPattern.test(f.name.slice(0,-4))))))
    throw Error('Shared Word directory contains unrecognized files')
  for (const file of files) unlinkSync(join(directory, file.name))
  rmdirSync(directory)
}

function cleared(store: Store, conversationId: string) {
  const fence = store.historyFence.current()
  return fence.roots.has(conversationId) || fence.records.get('chat-conversation')?.has(conversationId)
}

export function sharedWord(host: Runtime, conversationId: string, path: string) {
  if (cleared(host.store, conversationId)) return
  const row = host.store.get<SharedWord>(sharedWordRecord, stableDigest(path))
  return row?.conversationId === conversationId && row.path === path && !row.state ? row : undefined
}

export function recordSharedWordEdit(host: Runtime, row: SharedWord, before: string, revision: string, textOnly: boolean) {
  const prior = row.revision === before ? row.priorTextRevisions ?? [] : []
  host.store.put(sharedWordRecord, stableDigest(row.path), {
    ...row, revision, priorTextRevisions: textOnly ? [...prior.slice(-23), before] : [],
  })
}

export async function createSharedWord(host: Runtime, conversationId: string, name: string, bytes: Buffer, check: () => void) {
  const pending = { store: host.store, conversationId }
  const current = () => {
    if (cleared(host.store, conversationId)) throw new ToolNotExecutedError('The conversation was cleared')
  }
  current()
  creating.add(pending)
  try {
    return await writeSharedCopy(host, conversationId, name, bytes, () => { check(); current() })
  } finally {
    creating.delete(pending)
  }
}

async function writeSharedCopy(host: Runtime, conversationId: string, name: string, bytes: Buffer, check: () => void) {
  const root = join(await realpath(host.config.stateDir), 'shared-word')
  await mkdir(root, { recursive: true, mode: 0o700 })
  if (await realpath(root) !== root) throw new ToolNotExecutedError('The shared Word directory changed')
  const dir = join(root, randomUUID())
  await mkdir(dir, { mode: 0o700 })
  const stem = basename(name).slice(0, -5).replace(/[\x00-\x1f\x7f]/g, '_').slice(0, 64)
  const path = join(dir, stem + '-shared.docx')
  const id = stableDigest(path)
  try {
    // Commit ownership before any bytes can survive a crash. Pending copies
    // are eligible for history deletion but cannot be opened or delegated.
    host.store.atomic(() => {
      if (cleared(host.store, conversationId)) throw new ToolNotExecutedError('The conversation was cleared')
      host.store.put(sharedWordRecord, id, { path, conversationId, state:'pending' })
    })
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 })
    host.store.atomic(() => {
      check()
      host.store.put(sharedWordRecord, id, { path, conversationId })
    })
    return path
  } catch (error) {
    removeSharedWordDirectory(host.config.stateDir, join(host.config.stateDir,'shared-word',basename(dir)), path)
    // A concurrent reset may already have recorded the id in its ledger.
    host.store.atomic(() => {
      if (!cleared(host.store,conversationId))
        host.store.db.prepare("DELETE FROM records WHERE kind=? AND id=? AND json_extract(body,'$.state')='pending'").run(sharedWordRecord,id)
    })
    throw error
  }
}

export async function queueSharedWord<T>(path: string, edit: () => Promise<T>, drained: () => void) {
  const next = (queues.get(path) ?? Promise.resolve()).then(edit)
  const tail = next.then(() => {}, () => {})
  queues.set(path, tail)
  try { return await next }
  finally {
    if (queues.get(path) === tail) {
      queues.delete(path)
      drained()
    }
  }
}

export async function saveSharedWord(path: string, bytes: Buffer, check: () => Promise<void>) {
  const dir = dirname(path)
  const temporary = join(dir, randomUUID() + '.tmp')
  if (await realpath(dir) !== dir) throw new ToolNotExecutedError('The shared Word directory changed')
  await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 })
  try {
    await check()
    await rename(temporary, path)
  } finally {
    await rm(temporary, { force: true })
  }
}
