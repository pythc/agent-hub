import { createHash, randomUUID } from 'node:crypto'
import { link, lstat, mkdir, open, realpath, rename, rmdir, unlink } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { z } from 'zod'
import { ChatError } from './chat-errors.ts'
import { isHostPrivateFile } from './private-files.ts'
import {
  listWorkbenchFiles,
  openWorkbenchFile,
  readWorkbenchFile,
  unavailableFile,
  visibleWorkbenchPath,
  workbenchDirectory,
} from './chat-workbench-files.ts'

const pathSchema = z.string().refine(visibleWorkbenchPath)
const revision = z.string().regex(/^[a-f0-9]{64}$/)
const textLimit = 512 * 1024
const transferLimit = 16 * 1024 * 1024
const mutation = z.discriminatedUnion('action', [
  z.object({ action: z.literal('save'), path: pathSchema, text: z.string().max(textLimit), revision }),
  z.object({
    action: z.literal('create'),
    path: pathSchema,
    base64: z
      .string()
      .max(Math.ceil(transferLimit / 3) * 4)
      .optional(),
  }),
  z.object({ action: z.literal('mkdir'), path: pathSchema }),
  z.object({ action: z.literal('rmdir'), path: pathSchema }),
  z.object({ action: z.literal('remove'), path: pathSchema, revision }),
  z.object({ action: z.literal('move'), path: pathSchema, to: pathSchema, revision }),
  z.object({ action: z.literal('copy'), path: pathSchema, to: pathSchema, revision }),
])
const conflict = () =>
  new ChatError('file_conflict', 'The file changed. Review the current version before saving.', 409)
const tooLarge = () => new ChatError('file_too_large', 'File exceeds the transfer or editing limit.', 413)
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const media: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
}

type File = Awaited<ReturnType<typeof openWorkbenchFile>>
async function version(file: Pick<File, 'handle'>) {
  const { dev, ino, size, ctimeNs, mtimeNs } = await file.handle.stat({ bigint: true })
  return digest([dev, ino, size, ctimeNs, mtimeNs].join('/'))
}
async function readBytes(file: File, max: number, preview = false) {
  if (!preview && file.size > max) throw tooLarge()
  const bytes = Buffer.alloc(Math.min(max, file.size))
  for (let start = 0; start < bytes.length; ) {
    const { bytesRead } = await file.handle.read(bytes, start, bytes.length - start, start)
    if (!bytesRead) throw conflict()
    start += bytesRead
  }
  await file.verify()
  return bytes
}
function decode(bytes: Buffer, truncated = false) {
  if (!bytes.includes(0)) {
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: truncated })
    } catch {}
  }
  return undefined
}
export async function explorerFile(root: string, path: string, known?: string) {
  const file = await openWorkbenchFile(root, path)
  try {
    const revision = await version(file)
    await file.verify()
    if (revision === known) return { unchanged: true as const, revision }
    const type = media[extname(path).toLowerCase()]
    const base = { revision, size: file.size, type, unchanged: false as const }
    if (type) return base
    const truncated = file.size > textLimit
    const bytes = await readBytes(file, textLimit, true)
    return {
      ...base,
      truncated,
      text: decode(bytes, truncated),
      bom: bytes.subarray(0, 3).equals(Buffer.from([239, 187, 191])),
    }
  } finally {
    await file.handle.close()
  }
}
export async function explorerDownload(root: string, path: string, inline: boolean) {
  const file = await openWorkbenchFile(root, path)
  try {
    const image = media[extname(path).toLowerCase()]
    const type = inline && image?.startsWith('image/') && image
    return {
      bytes: await readBytes(file, transferLimit),
      headers: {
        'content-disposition':
          (type ? 'inline' : 'attachment') +
          "; filename*=UTF-8''" +
          encodeURIComponent(basename(path)).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16)),
        'content-type': type || 'application/octet-stream',
        'cache-control': 'private, no-store',
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'; frame-ancestors 'self'",
      },
    }
  } finally {
    await file.handle.close()
  }
}
export async function explorerDirectory(root: string, path: string) {
  const entries = await workbenchDirectory(root, path)
  return entries
    .map((e) => ({ name: e.name, dir: e.resource.startsWith('chat-directory/') }))
    .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }))
}

// Literal, bounded, cancellable search. Return line references, never a second file cache.
export async function explorerSearch(root: string, input: string, aborted: () => boolean) {
  const query = z.string().min(1).max(128).parse(input).toLowerCase()
  const { files, truncated } = await listWorkbenchFiles(root)
  const results: { path: string; line: number; snippet: string }[] = []
  let budget = 12 * 1024 * 1024,
    visited = 0,
    partial = truncated
  for (const { path } of files) {
    if (aborted() || ++visited > 1000 || budget <= 0) return { results, truncated: true }
    const file = await openWorkbenchFile(root, path).catch(() => undefined)
    if (!file) continue
    if (file.size > textLimit || file.size > budget) {
      await file.handle.close()
      partial = true
      continue
    }
    budget -= file.size
    const value = await readWorkbenchFile(file).catch(() => undefined)
    if (!value?.text) continue
    let line = 0
    for (const text of value.text.split(/\r\n?|\n/)) {
      line++
      const at = text.toLowerCase().indexOf(query)
      if (at < 0) continue
      results.push({ path, line, snippet: text.slice(Math.max(0, at - 45), at + query.length + 90).trim() })
      if (results.length >= 150) return { results, truncated: true }
    }
  }
  return { results, truncated: partial }
}
async function checkedPath(root: string, path: string) {
  const target = join(root, path)
  if (isHostPrivateFile(target) || (await realpath(dirname(target)).catch(() => null)) !== dirname(target))
    throw unavailableFile()
  return target
}
// Use the same per-name locks as direct edits. A symlink, hard link, stale version
// or an occupied destination must never be followed or silently overwritten.
export async function changeExplorer(root: string, input: unknown, authorize: () => void) {
  const op = mutation.parse(input)
  const target = await checkedPath(root, op.path)
  const to = 'to' in op ? await checkedPath(root, op.to) : undefined
  const locks = new Set<string>()
  const cleanup: string[] = []
  let current: File | undefined
  try {
    for (const path of [target, to]) {
      if (!path) continue
      const lock = join(dirname(path), '.roppo-lock-' + digest(basename(path).normalize('NFC').toLowerCase()))
      if (locks.has(lock)) throw conflict()
      const handle = await open(lock, 'wx', 0o600)
      locks.add(lock)
      cleanup.push(lock)
      await handle.close()
    }
    const check = async () => {
      await checkedPath(root, op.path)
      if ('to' in op) await checkedPath(root, op.to)
      if (current)
        await current.verify().catch(() => {
          throw conflict()
        })
      authorize()
    }
    if (op.action === 'mkdir' || op.action === 'rmdir') {
      await check()
      if (op.action === 'mkdir') await mkdir(target)
      else {
        if (!(await lstat(target)).isDirectory() || (await realpath(target)) !== target) throw unavailableFile()
        await rmdir(target)
      }
      return { ok: true }
    }
    if ('revision' in op) {
      current = await openWorkbenchFile(root, op.path)
      if ((await version(current)) !== op.revision) throw conflict()
    }
    if (op.action === 'remove') {
      await check()
      await unlink(target)
      return { ok: true }
    }
    if (op.action === 'move') {
      await check()
      await link(target, to!)
      // link() is exclusive, unlike rename(). Roll it back on failed removal,
      // but only if both names still point to our open file.
      const src = await current!.handle.stat({ bigint: true })
      const same = async (path: string) => {
        const st = await lstat(path, { bigint: true }).catch(() => undefined)
        return st?.ino === src.ino && st.dev === src.dev && st.nlink === 2n
      }
      try {
        await checkedPath(root, op.path)
        await checkedPath(root, op.to)
        if (!(await same(target)) || !(await same(to!))) throw conflict()
        authorize()
        await unlink(target)
      } catch (error) {
        if ((await same(target)) && (await same(to!))) await unlink(to!)
        throw error
      }
      return { ok: true }
    }
    let bytes: Buffer
    if (op.action === 'save') {
      const previous = await readBytes(current!, textLimit)
      if (decode(previous) === undefined || op.text.includes('\0') || /[\ud800-\udfff]/u.test(op.text)) throw conflict()
      bytes = Buffer.from((previous.subarray(0, 3).equals(Buffer.from([239, 187, 191])) ? '\uFEFF' : '') + op.text)
      if (bytes.length > textLimit) throw tooLarge()
    } else if (op.action === 'copy') bytes = await readBytes(current!, transferLimit)
    else {
      bytes = Buffer.from(op.base64 ?? '', 'base64')
      if (bytes.length > transferLimit) throw tooLarge()
      if (bytes.toString('base64') !== (op.base64 ?? '')) throw new ChatError('invalid_upload', 'Invalid upload.', 400)
    }
    const dest = to ?? target
    const temp = join(dirname(dest), '.roppo-edit-' + randomUUID())
    const handle = await open(temp, 'wx', 0o600)
    cleanup.push(temp)
    try {
      await handle.writeFile(bytes)
      if (current) await handle.chmod((await current.handle.stat()).mode & 0o777)
      await handle.sync()
      await check()
      if (op.action === 'save') await rename(temp, dest)
      else {
        await link(temp, dest)
        await unlink(temp)
      }
      cleanup.pop()
      return { ok: true, revision: await version({ handle }) }
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof ChatError) throw error
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'EEXIST' || code === 'ENOTEMPTY')
      throw new ChatError('file_exists', 'Name in use, directory not empty or edit in progress.', 409)
    throw unavailableFile()
  } finally {
    await current?.handle.close()
    for (const path of cleanup.reverse()) await unlink(path).catch(() => {})
  }
}
