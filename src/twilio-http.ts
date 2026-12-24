import { randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import VoiceResponse from 'twilio/lib/twiml/VoiceResponse.js'
import { validateRequest } from 'twilio/lib/webhooks/webhooks.js'
import type { Runtime } from './runtime.ts'
import { stableDigest } from './sources.ts'
import { TwilioVoiceSource, type VoiceCall } from './connectors/twilio-voice.ts'

const entry = '/twilio/voice'
const number = /^\+[1-9]\d{6,14}$/
const maxBody = 32_768

function voiceSettings() {
  const token = process.env.TWILIO_AUTH_TOKEN?.trim()
  const to = process.env.ROPPO_TWILIO_NUMBER?.trim()
  const callers = process.env.ROPPO_TWILIO_CALLERS?.split(',').map(value => value.trim())
  const origin = process.env.ROPPO_TWILIO_PUBLIC_ORIGIN
  const port = Number(process.env.ROPPO_TWILIO_PORT ?? '4335')
  if (!token) throw Error('Set TWILIO_AUTH_TOKEN')
  if (!to || !number.test(to)) throw Error('Set ROPPO_TWILIO_NUMBER in E.164 format')
  if (!callers || callers.join(',') !== '*' && !callers.every(id => number.test(id)))
    throw Error('Set ROPPO_TWILIO_CALLERS to comma-separated E.164 numbers or *')
  if (!origin?.startsWith('https://') || !URL.canParse(origin) || new URL(origin).origin !== origin)
    throw Error('Set ROPPO_TWILIO_PUBLIC_ORIGIN to a canonical HTTPS origin without a trailing slash')
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid ROPPO_TWILIO_PORT')
  return { token, to, callers, origin, port }
}

function voiceSource(host: Runtime) {
  const [source] = host.sources.values()
  // Enabling management scopes on an unscoped shared host would affect its other sources.
  if (!(source instanceof TwilioVoiceSource) || host.sources.size !== 1 || host.config.execution.router?.mode !== 'host' ||
      !source.config.enabled || !source.config.capabilities.events || !source.config.capabilities.replies ||
      !source.config.allowedActors.includes('caller') || source.config.sandbox !== 'read-only' || source.config.tokenEnv)
    throw Error('Twilio Voice requires a dedicated host with the voice source and host Router. See examples/config.twilio.json')
  return source
}

function goodbye(message: string) {
  const response = new VoiceResponse()
  response.say(message)
  response.hangup()
  return response.toString()
}

function gather(response: VoiceResponse, call: VoiceCall, prompt: string) {
  call.next = entry + '/speech/' + randomUUID()
  response.gather({ input: ['speech'], language: 'en-US', speechTimeout: 'auto', timeout: 6,
    action: call.next, method: 'POST', actionOnEmptyResult: true }).say(prompt)
}

function wait(response: VoiceResponse, call: VoiceCall) {
  call.next = entry + '/wait/' + randomUUID()
  response.pause({ length: 2 })
  response.redirect({ method: 'POST' }, call.next)
}

function spoken(text: string) {
  const plain = text.replace(/[^\t\n\r\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, ' ').trim()
  const characters = Array.from(plain)
  return characters.length <= 600 ? plain : characters.slice(0, 600).join('') + '. The rest of this reply was trimmed.'
}

function dialogue(host: Runtime, source: TwilioVoiceSource, path: string, params: Record<string, string>) {
  const principal = stableDigest([params.AccountSid, params.To])
  const thread = stableDigest([principal, params.CallSid])
  const calls = source.calls
  source.prune()
  if (path === entry + '/status') {
    if (['completed','failed','canceled','busy','no-answer'].includes(params.CallStatus ?? '')) calls.delete(thread)
    return ''
  }
  let call = calls.get(thread)
  const response = new VoiceResponse()
  if (call?.previous?.path === path) {
    call.previous.authorize?.()
    return call.previous.xml
  }
  let authorize: (() => void) | undefined
  if (path === entry) {
    if (call) return goodbye('Please call again.')
    if (calls.size >= 16) return goodbye('All lines are busy. Please try again later.')
    call = { next: '', expires: Date.now() + 300_000, turn: 0, replies: new Map() }
    calls.set(thread, call)
    gather(response, call, 'Roppo AI. We transcribe your call. What can our team help with?')
  } else {
    if (!call || path !== call.next) return goodbye('This session ended. Please call again.')
    if (path.startsWith(entry + '/speech/')) {
      const speech = params.SpeechResult?.trim()
      if (speech) {
        source.receiveSpeech(host, principal, thread, speech)
        response.say('One moment.')
        wait(response, call)
      } else if (!call.turn && !call.retried) {
        call.retried = true
        gather(response, call, 'I didn’t hear anything. Please try again.')
      } else {
        calls.delete(thread)
        return goodbye('Thanks for calling Roppo. Goodbye.')
      }
    } else if (call.replies.size) {
      const replies = [...call.replies.values()]
      authorize = () => { for (const reply of replies) reply.authorize() }
      authorize()
      response.say(spoken(replies.map(reply => reply.text).join('. ')))
      call.replies.clear()
      if (source.pendingReports(host, call)) wait(response, call)
      else if (call.turn >= 5) {
        response.hangup()
        call.next = ''
      } else gather(response, call, 'Anything else?')
    } else if (Date.now() - call.waitingSince! >= 90_000) {
      calls.delete(thread)
      return goodbye('The team hasn’t answered in time. Please try again later.')
    } else {
      if (Date.now() - call.lastReminder! >= 15_000) {
        response.say('I’m still waiting for the team.')
        call.lastReminder = Date.now()
      }
      wait(response, call)
    }
  }
  const xml = response.toString()
  call.previous = { path, xml, authorize }
  return xml
}

/** Public tunnel target. No operator endpoints, proxy-derived URLs or request logging. */
export async function serveVoice(runtime: () => Runtime, available: () => boolean) {
  const settings = voiceSettings()
  voiceSource(runtime())
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const path = req.url ?? ''
    const reject = (status: number) => { res.writeHead(status).end() }
    if (req.method !== 'POST' || !/^\/twilio\/voice(?:\/status|\/(?:speech|wait)\/[a-f0-9-]{36})?$/.test(path)) return reject(404)
    if (req.headers['content-type']?.split(';')[0]?.trim() !== 'application/x-www-form-urlencoded') return reject(415)
    const signature = req.headers['x-twilio-signature']
    if (typeof signature !== 'string' || !signature) return reject(403)
    if (Number(req.headers['content-length']) > maxBody) return reject(413)
    const chunks: Buffer[] = []
    let bytes = 0
    for await (const chunk of req) {
      bytes += chunk.length
      if (bytes > maxBody) return reject(413)
      chunks.push(chunk)
    }
    const form = new URLSearchParams(Buffer.concat(chunks).toString('utf8'))
    const params = Object.fromEntries(form)
    if (Object.keys(params).length !== form.size) return reject(400)
    if (!validateRequest(settings.token, signature, settings.origin + path, params) ||
        params.To !== settings.to || params.Direction !== 'inbound' ||
        !/^AC[\da-f]{32}$/i.test(params.AccountSid ?? '') || !/^CA[\da-f]{32}$/i.test(params.CallSid ?? '') ||
        (settings.callers[0] !== '*' && !settings.callers.includes(params.From ?? ''))) return reject(403)
    if (!available() || !runtime().canWrite()) return reject(503)
    const host = runtime()
    const xml = dialogue(host, voiceSource(host), path, params)
    res.writeHead(xml ? 200 : 204, { 'content-type': 'text/xml; charset=utf-8', 'cache-control': 'no-store' }).end(xml)
  }
  const server = createServer({ requestTimeout: 10000, headersTimeout: 10000, maxHeaderSize: 8192 }, (req, res) => {
    void handle(req, res).catch(() => {
      if (!res.headersSent) res.writeHead(503)
      res.end()
    })
  })
  server.maxConnections = 64
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(settings.port, '127.0.0.1', resolve)
  })
  const cleanup = setInterval(() => {
    if (available()) for (const source of runtime().sources.values()) if (source instanceof TwilioVoiceSource) source.prune()
  }, 30_000).unref()
  return { close: async () => {
    clearInterval(cleanup)
    await new Promise<void>(resolve => server.close(() => resolve()))
  } }
}
