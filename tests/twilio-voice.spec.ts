import { randomBytes, randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getExpectedTwilioSignature } from 'twilio/lib/webhooks/webhooks.js'
import { afterEach, expect, it, vi } from 'vitest'
import { loadConfig } from '../src/config.ts'
import type { Model } from '../src/model.ts'
import { Runtime } from '../src/runtime.ts'
import { serve } from '../src/server.ts'
import type { TwilioVoiceSource } from '../src/connectors/twilio-voice.ts'

const origin = 'https://voice.example.org'
const entry = '/twilio/voice'
const token = randomBytes(32).toString('hex')
const sid = () => 'CA' + randomBytes(16).toString('hex')
const base = { AccountSid: 'AC' + randomBytes(16).toString('hex'), CallSid: sid(), Direction: 'inbound',
  From: '+12025550110', To: '+12025550111' }
const action = (xml: string) => /action="([^"]+)"/.exec(xml)![1]!
const redirect = (xml: string) => /<Redirect[^>]*>([^<]+)</.exec(xml)![1]!
let root: string
let host: Awaited<ReturnType<typeof serve>> | undefined
let runtime: Runtime
let url: string
afterEach(async () => {
  if (host) await host.shutdown()
  else await runtime?.close()
  host = undefined
  vi.unstubAllEnvs()
  if (root) rmSync(root, { recursive: true, force: true })
})

async function setup(model: Model = { run: async () => { throw Error('Unexpected model request') } }) {
  root = mkdtempSync(join(tmpdir(), 'voice-'))
  const config = loadConfig('examples/config.twilio.json')
  config.port = 0
  config.stateDir = join(root, 'state')
  config.sources[0]!.cwd = join(root, 'workspace')
  mkdirSync(config.sources[0]!.cwd)
  runtime = new Runtime(config, { model })
  const socket = createServer()
  await new Promise<void>(resolve => socket.listen(0, '127.0.0.1', resolve))
  const port = (socket.address() as { port: number }).port
  await new Promise<void>(resolve => socket.close(() => resolve()))
  url = 'http://127.0.0.1:' + port
  vi.stubEnv('ROPPO_TWILIO_ENABLED', '1')
  vi.stubEnv('TWILIO_AUTH_TOKEN', token)
  vi.stubEnv('ROPPO_TWILIO_PUBLIC_ORIGIN', origin)
  vi.stubEnv('ROPPO_TWILIO_PORT', String(port))
  vi.stubEnv('ROPPO_TWILIO_CALLERS', base.From)
  vi.stubEnv('ROPPO_TWILIO_NUMBER', base.To)
  return runtime.sources.get('voice') as TwilioVoiceSource
}

async function post(path: string, fields: Record<string, string> = {}, status = 200, signedOrigin = origin) {
  const params = { ...base, ...fields }
  const signature = getExpectedTwilioSignature(token, signedOrigin + path, params)
  const result = await fetch(url + path, { method: 'POST', headers: { connection: 'close', 'x-twilio-signature': signature,
    'x-forwarded-host': 'forged.example.org' }, body: new URLSearchParams(params) })
  expect(result.status).toBe(status)
  if (status === 200) expect(result.headers.get('content-type')).toContain('text/xml')
  return result.text()
}

it('is off without explicit opt-in and does not serve Voice on the operator port', async () => {
  await setup()
  vi.stubEnv('ROPPO_TWILIO_ENABLED', undefined)
  vi.stubEnv('TWILIO_AUTH_TOKEN', undefined)
  host = await serve(runtime)
  await expect(fetch(url + entry)).rejects.toThrow()
  expect((await fetch(host.url + entry, { method: 'POST' })).ok).toBe(false)
})

it('fails closed on incomplete configuration', async () => {
  await setup()
  vi.stubEnv('TWILIO_AUTH_TOKEN', undefined)
  await expect(serve(runtime)).rejects.toThrow('TWILIO_AUTH_TOKEN')
})

it('checks the public URL, signed routing fields, caller policy and bounded input before dispatch', async () => {
  const source = await setup()
  host = await serve(runtime)
  await post('/status', {}, 404)
  await post(entry, {}, 403, 'https://forged.example.org')
  await post(entry, { From: '+12025550112' }, 403)
  await post(entry, { To: '+12025550112' }, 403)
  await post(entry, { Direction: 'outbound-api' }, 403)
  await post(entry, { SpeechResult: 'a'.repeat(33000) }, 413)
  expect((await fetch(url + entry, { method: 'POST', body: new URLSearchParams(base) })).status).toBe(403)
  const first = await post(entry)
  expect(first).toContain('input="speech"')
  expect(await post(entry)).toBe(first)
  const retry = await post(action(first))
  expect(retry).toContain('try again')
  expect(await post(action(retry))).toContain('<Hangup')
  expect(source.calls.size).toBe(0)
  expect(runtime.store.list('trigger')).toEqual([])
})

it('routes a transcript through the Router, Worker and outbox, then speaks the authorized summary once per turn', async () => {
  const roles: string[] = []
  let finish!: () => void
  const worker = new Promise<void>(resolve => { finish = resolve })
  const source = await setup({ async run(r) {
    roles.push(r.role ?? 'unknown')
    const threadId = r.threadId ?? randomUUID(), turnId = randomUUID()
    r.onThread?.(threadId)
    r.onTurn?.(turnId)
    const result = (value: object) => ({ threadId, turnId, text: JSON.stringify(value) })
    if (r.role === 'worker') {
      await worker
      return result({ state: 'ready', summary: 'Check the venue', reply: 'Check the venue',
        question: null, askedBy: null, handbacks: [], decision: null })
    }
    if (roles.length === 1) {
      const list = await r.onTool!('worker_manage', { action: 'list' }, 'list')
      const revision = JSON.parse(list.contentItems[0]!.text!).revision
      const assignment = await r.onTool!('worker_manage', { action: 'assign', id: 'planner',
        requestId: 'plan', revision, text: 'Plan the launch' }, 'assign')
      if (!assignment.success) throw Error(JSON.stringify(assignment))
      return result({ reply: 'The planner is checking.' })
    }
    return result({ reply: 'Check the venue & <Hangup/>.' })
  } })
  host = await serve(runtime)
  const input = action(await post(entry))
  const fields = { SpeechResult: 'Ask the planner to plan the launch.', Confidence: '0.9' }
  const pending = await post(input, fields)
  expect(await post(input, fields)).toBe(pending)
  const events = runtime.store.list<{ id: string }>('trigger').filter(t => t.id.startsWith('voice:'))
  expect(events).toMatchObject([{ source: 'voice', text: fields.SpeechResult }])
  expect(JSON.stringify(runtime.store.list('trigger'))).not.toContain(base.From)
  expect(JSON.stringify(runtime.settings.current())).not.toContain(token)
  const call = [...source.calls.values()][0]!
  let progress: string
  try {
    await vi.waitFor(() => expect(call.replies.size).toBe(1), { timeout: 5000 })
    progress = await post(redirect(pending))
  } finally { finish() }
  expect(progress).toContain('planner is checking')
  const polling = redirect(progress)
  await vi.waitFor(() => expect([...call.replies.values()].some(x => x.text.includes('venue')),
    JSON.stringify([roles, runtime.store.list('router-error'), runtime.store.deliveries()])).toBe(true), { timeout: 8000 })
  expect(roles).toEqual(['router', 'worker', 'router'])
  const answer = await post(polling)
  expect(answer).toContain('Check the venue &amp; &lt;Hangup/&gt;.')
  expect(await post(polling)).toBe(answer)
  expect(call.replies.size).toBe(0)
  await post(action(answer), { SpeechResult: 'And the date?' })
  expect(call.turn).toBe(2)
  expect(runtime.scopes.bindings()).toHaveLength(1)
  await post(entry + '/status', { CallStatus: 'completed' }, 204)
  expect(source.calls.size).toBe(0)
  expect(await post(polling)).not.toContain('venue')
}, 15000)

it('isolates concurrent callers, rejects crossed callbacks and bounds waiting', async () => {
  const source = await setup()
  // Keep both jobs queued so a real scheduler tick cannot race the simulated deadline.
  vi.spyOn(runtime, 'start').mockImplementation(() => {})
  vi.stubEnv('ROPPO_TWILIO_CALLERS', '*')
  host = await serve(runtime)
  const other = { CallSid: sid(), From: '+12025550113' }
  const a = action(await post(entry)), b = action(await post(entry, other))
  expect(await post(a, { ...other, SpeechResult: 'crossed' })).toContain('<Hangup')
  const waiting = redirect(await post(a, { SpeechResult: 'Alice' }))
  await post(b, { ...other, SpeechResult: 'Bob' })
  expect(new Set(runtime.scopes.bindings().map(b => b.tenantId)).size).toBe(2)
  const first = [...source.calls.values()][0]!
  first.waitingSince = Date.now() - 91_000
  expect(await post(waiting)).toContain('in time')
  expect(source.calls.size).toBe(1)
  expect(runtime.store.list('trigger')).toHaveLength(2)
})

it('rechecks delivery rights before playback and refuses stale callbacks after a restart', async () => {
  const source = await setup({ async run() {
    return { threadId: randomUUID(), turnId: randomUUID(), text: JSON.stringify({ reply: 'Private result' }) }
  } })
  host = await serve(runtime)
  const input = action(await post(entry))
  const fields = { SpeechResult: 'Quick question' }
  const poll = redirect(await post(input, fields))
  const call = [...source.calls.values()][0]!
  await vi.waitFor(() => expect(call.replies.size).toBe(1), { timeout: 5000 })
  runtime.store.put('router-cancelled', call.triggerId!, { at: Date.now() })
  expect(await post(poll, {}, 503)).not.toContain('Private result')
  const config = structuredClone(runtime.config)
  await host.shutdown()
  runtime = new Runtime(config, { model: { run: async () => { throw Error('Unexpected replay') } } })
  host = await serve(runtime)
  expect(await post(poll)).toContain('<Hangup')
  expect(await post(input, fields)).toContain('<Hangup')
  expect(runtime.store.list('trigger')).toHaveLength(1)
})
