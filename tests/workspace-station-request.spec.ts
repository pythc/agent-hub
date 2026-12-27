import { afterEach, expect, it, vi } from 'vitest'
import { actOnPeer, readPeers } from '../web/workspace-ui/src/live/useStation.ts'

const origin = 'http://127.0.0.1:8101'
const endpoint = origin + '/api/settings/roppo-peers'

afterEach(() => { vi.unstubAllGlobals() })

it('keeps device requests on this origin without redirects or a Referer', async () => {
  vi.stubGlobal('location', new URL('/chat#conversation/example', origin))
  const requests: Request[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    expect(url).toBe(endpoint)
    requests.push(new Request(url, init))
    return Response.json({})
  })
  const controller = new AbortController()
  const action = { action: 'preview', invitation: 'only-in-the-request-body' } as const
  await readPeers(controller.signal)
  await actOnPeer(action, controller.signal)
  expect(requests).toHaveLength(2)
  expect(requests.map(r => [r.method, r.mode])).toEqual([['GET', 'same-origin'], ['POST', 'cors']])
  for (const request of requests) {
    expect(request.credentials).toBe('same-origin')
    expect(request.redirect).toBe('error')
    expect(request.referrerPolicy).toBe('no-referrer')
    expect(request.cache).toBe('no-store')
  }
  expect(await requests[1]!.json()).toEqual(action)
  controller.abort()
  expect(requests.every(r => r.signal.aborted)).toBe(true)
})

it('stops before fetch when there is no usable page origin', () => {
  vi.stubGlobal('location', { origin: 'null' })
  const send = vi.fn()
  vi.stubGlobal('fetch', send)
  expect(() => readPeers(new AbortController().signal)).toThrow(TypeError)
  expect(send).not.toHaveBeenCalled()
})

it('propagates an origin refusal without retrying or changing transport', async () => {
  vi.stubGlobal('location', new URL(origin))
  const send = vi.fn(async () => Response.json({ code: 'same_origin_required' }, { status: 403 }))
  vi.stubGlobal('fetch', send)
  await expect(actOnPeer({ action: 'receipt_history', direction: 'sent' }, new AbortController().signal))
    .rejects.toMatchObject({ status: 403, code: 'same_origin_required' })
  expect(send).toHaveBeenCalledTimes(1)
})
