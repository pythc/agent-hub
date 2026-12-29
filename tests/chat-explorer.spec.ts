import { randomUUID } from 'node:crypto'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { configSchema } from '../src/config.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import {
  changeExplorer,
  explorerDirectory,
  explorerDownload,
  explorerFile,
  explorerSearch,
} from '../src/chat-explorer.ts'

const roots: string[] = []
function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'roppo-explorer-')))
  roots.push(dir)
  const root = join(dir, 'workspace')
  mkdirSync(root)
  const file = (path: string) => join(root, path)
  const op = (action: string, path: string, options: Record<string, unknown> = {}) =>
    changeExplorer(root, { action, path, ...options }, () => {})
  return { root, dir, file, op }
}
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it('keeps UTF-8 BOM, line endings and mode, rejects stale saves and never overwrites a destination', async () => {
  const { root, file, op } = fixture()
  await op('mkdir', 'src')
  const path = 'src/脚本.sh'
  writeFileSync(file(path), '\uFEFFone\r\ntwo\r\n', { mode: 0o751 })
  const initial = await explorerFile(root, path)
  expect(initial).toMatchObject({ text: 'one\r\ntwo\r\n', bom: true })
  const { revision } = initial
  expect(await explorerFile(root, path, revision)).toEqual({ unchanged: true, revision })
  const saved = await op('save', path, { revision, text: 'three\r\n' })
  expect(statSync(file(path)).mode & 0o777).toBe(0o751)
  expect(readFileSync(file(path), 'utf8')).toBe('\uFEFFthree\r\n')
  await expect(op('save', path, { revision, text: 'stale' })).rejects.toMatchObject({ status: 409 })
  const next = { revision: saved.revision, to: 'copy.sh' }
  await op('copy', path, next)
  await expect(op('move', path, next)).rejects.toMatchObject({ status: 409 })
  await expect(op('create', 'copy.sh')).rejects.toMatchObject({ status: 409 })
  await expect(op('rmdir', 'src')).rejects.toMatchObject({ status: 409 })
  await op('move', path, { ...next, to: 'new.sh' })
  expect(await explorerDirectory(root, 'src')).toEqual([])
  await op('rmdir', 'src')
  await expect(op('remove', 'new.sh', next)).rejects.toMatchObject({ status: 409 })
  await op('remove', 'new.sh', await explorerFile(root, 'new.sh'))
  expect(readdirSync(root)).toEqual(['copy.sh'])
})

it('does not traverse links, overwrite a changing file, or expose private entries', async () => {
  const { dir, root, file, op } = fixture()
  writeFileSync(file('.env'), 'secret')
  writeFileSync(file('ok'), 'initial')
  const outsider = join(dir, 'outside')
  mkdirSync(outsider)
  symlinkSync(outsider, file('pointer'))
  linkSync(file('ok'), file('alias'))
  for (const path of ['.env', 'pointer/test', '../../test', '/absolute', 'node_modules/x', '.git/config']) {
    await expect(op('create', path)).rejects.toThrow()
  }
  await expect(explorerFile(root, 'alias')).rejects.toThrow()
  await expect(explorerDownload(root, 'ok', false)).rejects.toThrow()
  expect(readdirSync(outsider)).toEqual([])
  expect(await explorerSearch(root, 'secret', () => false)).toMatchObject({ results: [] })
  await op('create', 'a')
  const { revision } = await explorerFile(root, 'a')
  const results = await Promise.allSettled(['first', 'second'].map((text) => op('save', 'a', { revision, text })))
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  const fresh = await explorerFile(root, 'a')
  await expect(
    changeExplorer(root, { action: 'save', path: 'a', text: 'stale', revision: fresh.revision }, () => {
      throw Error('fenced')
    }),
  ).rejects.toThrow()
  expect(['first', 'second']).toContain(readFileSync(file('a'), 'utf8'))
  expect(readdirSync(root).some((p) => p.startsWith('.roppo-'))).toBe(false)
})

it('limits previews and searches, keeps binary bytes, and never serves user HTML inline', async () => {
  const { root, file, op } = fixture()
  const bytes = Buffer.from([0, 1, 254, 255])
  await op('create', 'raw.bin', { base64: bytes.toString('base64') })
  const binary = await explorerFile(root, 'raw.bin')
  expect(binary).toMatchObject({ size: 4, text: undefined })
  expect((await explorerDownload(root, 'raw.bin', false)).bytes).toEqual(bytes)
  await expect(op('save', 'raw.bin', { text: 'no', revision: binary.revision })).rejects.toThrow()
  writeFileSync(file('demo.html'), 'line 1\nCheckMe here')
  expect((await explorerDownload(root, 'demo.html', true)).headers['content-disposition']).toMatch(/^attachment/)
  expect(await explorerSearch(root, 'checkMe', () => false)).toMatchObject({
    results: [{ line: 2, path: 'demo.html' }],
  })
  writeFileSync(file('large.txt'), Buffer.alloc(524289, 32))
  const large = await explorerFile(root, 'large.txt')
  expect(large).toMatchObject({ truncated: true })
  await expect(op('save', 'large.txt', { text: 'first lines only', revision: large.revision })).rejects.toMatchObject({
    status: 413,
  })
  writeFileSync(file('rows.txt'), 'checkme\n'.repeat(201))
  const found = await explorerSearch(root, 'checkme', () => false)
  expect(found.truncated).toBe(true)
  expect(found.results).toHaveLength(150)
})

it('uses the current Direct workspace and requires local, same-origin access for mutations', async () => {
  const { root, dir } = fixture()
  const runtime = new Runtime(
    configSchema.parse({
      stateDir: join(dir, 'state'),
      port: 0,
      work: { sandboxDriver: 'disabled' },
      execution: { router: { mode: 'assessment' }, workers: [] },
      sources: [{ id: 'local', kind: 'local', cwd: root, allowedActors: ['operator'] }],
    }),
    {
      model: {
        async run() {
          return { threadId: randomUUID(), turnId: randomUUID(), text: 'done' }
        },
      },
    },
  )
  const host = await serve(runtime)
  try {
    const chat = runtime.chat.create('local-operator', undefined, 'direct')
    const url = host.url + '/api/chat/conversations/' + chat.id + '/workbench/explorer'
    const headers = {
      authorization: 'Bearer ' + readFileSync(host.tokenPath, 'utf8').trim(),
      origin: host.url,
      'content-type': 'application/json',
    }
    const post = { method: 'POST', body: JSON.stringify({ action: 'create', path: 'note.txt' }) }
    expect((await fetch(url, { headers })).status).toBe(200)
    expect((await fetch(url, { ...post, headers: { ...headers, 'x-forwarded-for': '127.0.0.1' } })).status).toBe(403)
    expect((await fetch(url, { ...post, headers })).status).toBe(200)
    expect((await fetch(url + '?view=file&path=note.txt', { headers })).status).toBe(200)
    expect(readdirSync(root)).not.toContain('note.txt')
    expect((await fetch(url + '?view=download&path=note.txt', { headers })).headers.get('content-disposition')).toMatch(
      /^attachment/,
    )
  } finally {
    await host.shutdown()
  }
}, 20000)
