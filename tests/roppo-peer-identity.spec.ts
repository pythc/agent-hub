import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { backupState, restoreState, verifyBackup } from '../src/backup.ts'
import { claim, fixture, pair as connect, path as route, type Host } from './fixtures/roppo-peer.ts'

const epoch = 'roppo-peer-epoch'
const scopes = { send: true, agent: true }

async function pair(a: Host, b: Host, conversation: string): Promise<string> {
  return (await connect(a, b, [conversation], scopes, true)).id
}

function onReply(b: Host, intercept: () => void) {
  const receive = b.runtime.peers.receive.bind(b.runtime.peers)
  return vi.spyOn(b.runtime.peers, 'receive').mockImplementation(async (socket, raw) => {
    const response = await receive(socket, raw)
    if (response.operation.endsWith('/request/response')) intercept()
    return response
  })
}

it.each(['controller', 'target'])('observes a different %s identity at startup, even without a request before shutdown', async side => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const host = side === 'controller' ? a : b
  const initial = host.epoch()
  await host.restart(host.replace)
  await host.restart(host.restore)
  const inventory = await host.inventory()
  expect((side === 'controller' ? inventory.peers : inventory.grants)[0]?.state).toBe('unavailable')
  expect(host.epoch()?.generation).not.toBe(initial?.generation)
  if (side === 'controller') expect(a.runtime.peers.agentTargets(a.owner)).toEqual([])
  const view = { action: 'view', id, conversation }
  expect(await a.command(view, 409)).toMatchObject({ code: 'peer_unavailable' })
  const fresh = await pair(a, b, conversation)
  await host.login()
  await host.restart()
  expect((await a.command({ ...view, id: fresh })).conversation.id).toBe(conversation)
  expect(await a.command(view, 409)).toMatchObject({ code: 'peer_unavailable' })
}, 45_000)

it.each(['refresh', 'view'])('withholds a late %s from an outgoing identity replaced after dispatch', async action => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const intercept = onReply(b, a.replace)
  const command = { action, id, ...(action === 'view' && { conversation }) }
  expect(await a.command(command, 409)).toEqual({ code: 'peer_unavailable' })
  intercept.mockRestore()
  await a.restart(a.restore)
  expect(await a.command(command, 409)).toEqual({ code: 'peer_unavailable' })
}, 45_000)

it('preserves a verified operation result across a live controller key change without exposing the link', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation), operationId = randomUUID()
  const intercept = onReply(b, a.replace)
  const sent = await a.command({ action: 'send', id, operationId, conversation, text: 'once' })
  intercept.mockRestore()
  expect(sent).toMatchObject({ id, operationId, state: 'accepted' })
  await a.restart(a.restore)
  const { peers, receipts } = await a.inventory()
  expect(receipts).toEqual([sent])
  expect(peers[0]?.state).toBe('unavailable')
  expect((await b.inventory()).received).toHaveLength(1)
}, 45_000)

it.each([false, true])('signs a lost refusal only with the original responder, even offline (pre-pair restore = %s)', async restored => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const previous = restored ? await backupState(b.config, join(b.root, 'pre-pair')) : undefined
  const id = await pair(a, b, conversation), operationId = randomUUID()
  const operation = { id, operationId }
  b.runtime.chat.setApprovalMode(b.owner, 'full')
  const intercept = onReply(b, () => { throw Error('Dropped reply') })
  expect((await a.command({ action: 'send', ...operation, conversation, text: 'declined' })).state).toBe('unknown')
  intercept.mockRestore()
  expect((await b.inventory()).received[0]).toMatchObject({ ...operation, state: 'rejected' })
  await a.command({ action: 'forget', id })
  await b.restart(async () => {
    b.remove()
    if (previous) {
      const rolled = await restoreState(b.config, previous.directory)
      expect(rolled.retainedRemoteRefusals).toBe(1)
      expect(verifyBackup(rolled.previous).schema).toBe(previous.schema)
      expect(existsSync(b.file)).toBe(false)
    }
  })
  a.runtime.config.work.network = b.runtime.config.work.network = false
  const input = { action: 'export_receipt', ...operation }
  expect(await b.command(input, 409)).toEqual({ code: 'peer_unavailable' })
  expect(existsSync(b.file)).toBe(false)
  b.restore()
  b.replace()
  // The export itself observes the new valid identity. Do not refresh the inventory.
  expect(await b.command(input, 409)).toEqual({ code: 'peer_unavailable' })
  b.restore()
  expect((await b.request(route, input, { cookie: '' })).status).toBe(401)
  await expect(b.runtime.peers.command(randomUUID(), input, {
    current() {}, signal: new AbortController().signal,
  })).rejects.toMatchObject({ code: 'peer_account_required' })
  const { proof } = await b.command(input)
  if (restored) expect(b.epoch()).toBeUndefined()
  expect(await a.command({ action: 'import_receipt', ...operation, proof })).toMatchObject({
    ...operation, state: 'rejected', issue: 'peer_approval_required',
  })
  await b.restart()
  expect((await b.inventory()).grants.map(g => g.state)).toEqual(restored ? [] : ['unavailable'])
  expect((await a.inventory()).peers).toEqual([])
}, 45_000)

it('can revoke locally without a key and never revives the remaining grant when the original file returns', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const revoked = await pair(a, b, conversation)
  const pending = await claim(a, b, [conversation], scopes, true)
  await b.restart(b.remove)
  b.runtime.config.work.network = false
  const grants = (await b.inventory()).grants
  expect(grants.map(g => g.state)).toEqual(['unavailable', 'unavailable', 'unavailable'])
  expect(grants.find(g => g.id === pending.id)?.verification).toBeUndefined()
  const revoke = { action: 'revoke', id: revoked }
  expect((await b.request(route, revoke, { cookie: '' })).status).toBe(401)
  await expect(b.runtime.peers.command(randomUUID(), revoke, {
    current() {}, signal: new AbortController().signal,
  })).rejects.toMatchObject({ code: 'peer_account_required' })
  expect((await b.command(revoke)).state).toBe('revoked')
  expect(existsSync(b.file)).toBe(false)
  b.runtime.config.work.network = true
  const nextId = await pair(a, b, conversation)
  await b.restart()
  const view = { action: 'view', id: nextId, conversation }
  expect((await a.command(view)).conversation.id).toBe(conversation)
  await b.restart(b.restore)
  const states = Object.fromEntries((await b.inventory()).grants.map(g => [g.id, g.state]))
  expect(states).toEqual({ [id]: 'unavailable', [revoked]: 'revoked', [nextId]: 'unavailable', [pending.id]: 'unavailable' })
  expect(await b.command({ action: 'decide', ...pending, accept: true }, 409)).toEqual({ code: 'peer_unavailable' })
  expect(await a.command({ ...view, id }, 409)).toMatchObject({ code: 'peer_unavailable' })
  expect((await b.command({ action: 'revoke', id })).state).toBe('revoked')
  await b.restart()
  expect((await b.inventory()).grants.find(g => g.id === id)?.state).toBe('revoked')
}, 45_000)

it('upgrades a legacy epoch without breaking ordinary restarts or rotating for a transient read failure', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  expect(b.epoch()).toBeUndefined()
  expect(existsSync(b.file)).toBe(false)
  const id = await pair(a, b, conversation)
  const { generation, revision } = b.epoch()!
  b.runtime.store.put('settings', epoch, { generation, revision })
  await b.restart()
  const view = { action: 'view', id, conversation }
  expect((await a.command(view)).conversation.id).toBe(conversation)
  // The same identity in a new file remains the same device.
  const original = JSON.parse(readFileSync(b.file, 'utf8'))
  b.remove()
  writeFileSync(b.file, JSON.stringify(original, null, 2), { mode: 0o600 })
  expect((await a.command(view)).conversation.id).toBe(conversation)
  await b.restart(b.remove)
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect(existsSync(b.file)).toBe(false)
  writeFileSync(b.file, 'not a device', { mode: 0o600 })
  await b.restart()
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  await a.command(view, 409)
  expect(readFileSync(b.file, 'utf8')).toBe('not a device')
  await b.login()
  b.restore()
  await b.restart()
  expect((await a.command(view)).conversation.id).toBe(conversation)
  expect(b.epoch()?.generation).toBe(generation)
  // A pre-revision epoch cannot establish continuity of the account.
  b.runtime.store.put('settings', epoch, generation)
  await b.restart()
  expect(await a.command(view, 409)).toMatchObject({ code: 'peer_unavailable' })
}, 45_000)

it('persists a changed device ID first observed inside a rolled-back transaction', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const initial = b.epoch()
  const identity = JSON.parse(readFileSync(b.file, 'utf8'))
  b.remove()
  writeFileSync(b.file, JSON.stringify({ ...identity, id: randomUUID() }), { mode: 0o600 })
  expect(() => b.runtime.store.atomic(() => {
    expect(b.runtime.peers.inventory(b.owner).grants[0]?.state).toBe('unavailable')
    throw Error('Rollback')
  })).toThrow('Rollback')
  await Promise.resolve()
  expect(b.epoch()?.generation).not.toBe(initial?.generation)
  await b.restart(b.restore)
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_unavailable' })
}, 45_000)

it('blocks access on an unpersisted key change with the same device ID and retries at shutdown', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const initial = b.epoch()
  const originalId = JSON.parse(readFileSync(b.file, 'utf8')).id
  b.replace()
  const replacement = JSON.parse(readFileSync(b.file, 'utf8'))
  writeFileSync(b.file, JSON.stringify({ ...replacement, id: originalId }), { mode: 0o600 })
  b.runtime.store.db.exec(
    'CREATE TEMP TRIGGER fail_pin BEFORE UPDATE OF body ON records ' +
    "WHEN NEW.kind='settings' AND NEW.id='roppo-peer-epoch' BEGIN SELECT RAISE(ABORT,'Fixture write failed'); END",
  )
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect(b.epoch()).toEqual(initial)
  b.runtime.store.db.exec('DROP TRIGGER fail_pin')
  await b.restart(b.restore)
  expect(b.epoch()?.generation).not.toBe(initial?.generation)
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_unavailable' })
}, 45_000)

it('treats a public-only replacement as an unreadable identity, not a valid rotation', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const initial = b.epoch()
  b.replace()
  const other = JSON.parse(readFileSync(b.file, 'utf8'))
  writeFileSync(b.file, JSON.stringify({ ...other, privateKey: other.publicKey }), { mode: 0o600 })
  await b.restart()
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect(b.epoch()).toEqual(initial)
  b.restore()
  await b.restart()
  expect((await a.command({ action: 'view', id, conversation })).conversation.id).toBe(conversation)
}, 45_000)

it('never treats two absent bindings as matching identities', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  for (const host of [a, b]) {
    host.remove()
    host.runtime.store.db.exec(
      "UPDATE records SET body=json_remove(body,'$.binding') WHERE kind IN ('roppo-peer-grant','roppo-peer-link')",
    )
  }
  expect((await b.inventory()).grants[0]?.state).toBe('unavailable')
  expect((await a.inventory()).peers[0]?.state).toBe('unavailable')
  expect(a.runtime.peers.agentTargets(a.owner)).toEqual([])
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_unavailable' })
  expect(existsSync(a.file) || existsSync(b.file)).toBe(false)
}, 45_000)

it('retires an observed replacement even when the old account file is temporarily unavailable', async () => {
  const a = await fixture(), b = await fixture(), conversation = b.create()
  const id = await pair(a, b, conversation)
  const account = join(b.runtime.config.stateDir, 'personal-account.json')
  const initial = b.epoch()
  b.replace()
  renameSync(account, account + '.held')
  try {
    expect(b.runtime.peers.inventory(b.owner).grants[0]?.state).toBe('unavailable')
    expect(await b.command({
      action: 'invite', name: 'B', hours: 1, conversations: [conversation],
      scopes: { send: false, agent: false, stop: false, history: false },
    }, 403)).toEqual({ code: 'peer_account_required' })
  } finally {
    renameSync(account + '.held', account)
  }
  await b.restart(b.restore)
  expect(b.epoch()?.generation).not.toBe(initial?.generation)
  expect(await a.command({ action: 'view', id, conversation }, 409)).toEqual({ code: 'peer_unavailable' })
}, 45_000)
