import { afterEach, expect, it, vi } from 'vitest'
import { visibleEvents } from '../src/live/api.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

it('releases background connections and resumes each subscription once on tab and history restores', () => {
  const page = Object.assign(new EventTarget(), { visibilityState: 'hidden' })
  const lifecycle = new EventTarget()
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', lifecycle)
  vi.stubGlobal('EventSource', class extends EventTarget {
    close = vi.fn()
    constructor(readonly url: string) { super() }
  })

  const subscriptions: EventSource[] = []
  const refresh = vi.fn()
  const unsubscribe = visibleEvents('/events', stream => {
    subscriptions.push(stream)
    stream.addEventListener('open', refresh)
  })
  function visibility(state: string) {
    page.visibilityState = state
    page.dispatchEvent(new Event('visibilitychange'))
  }
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(0)
  visibility('visible')
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(1)
  subscriptions[0].dispatchEvent(new Event('open'))
  visibility('hidden')
  expect(subscriptions[0].close).toHaveBeenCalledOnce()
  visibility('visible')
  expect(subscriptions).toHaveLength(2)
  subscriptions[1].dispatchEvent(new Event('open'))
  expect(refresh).toHaveBeenCalledTimes(2)
  lifecycle.dispatchEvent(new Event('pagehide'))
  expect(subscriptions[1].close).toHaveBeenCalledOnce()
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(3)
  unsubscribe()
  expect(subscriptions[2].close).toHaveBeenCalledOnce()
  visibility('hidden')
  visibility('visible')
  lifecycle.dispatchEvent(new Event('pageshow'))
  expect(subscriptions).toHaveLength(3)
})

function interruptedEvents() {
  vi.useFakeTimers()
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const lifecycle = Object.assign(new EventTarget(), { setTimeout, clearTimeout })
  class Source extends EventTarget {
    static CLOSED = 2
    readyState = 0
    close = vi.fn()
    drop(state = Source.CLOSED) {
      this.readyState = state
      this.dispatchEvent(new Event('error'))
    }
  }
  vi.stubGlobal('document', page)
  vi.stubGlobal('window', lifecycle)
  vi.stubGlobal('EventSource', Source)
  const streams: Source[] = []
  const stop = visibleEvents('/events', stream => streams.push(stream as unknown as Source))
  return { page, streams, stop, signal: (event: string) => lifecycle.dispatchEvent(new Event(event)) }
}

it('lets the browser reconnect an active stream and bounds retries of permanently closed streams', () => {
  const { streams, signal, stop } = interruptedEvents()
  streams[0].drop(0)
  signal('online')
  vi.runAllTimers()
  expect(streams).toHaveLength(1)
  for (let index = 0; index < 3; index++) {
    streams[index].drop()
    streams[index].drop()
    expect(streams).toHaveLength(index + 1)
    vi.runAllTimers()
    expect(streams).toHaveLength(index + 2)
  }
  streams[3].drop()
  vi.runAllTimers()
  expect(streams).toHaveLength(4)
  signal('online')
  expect(streams).toHaveLength(5)
  streams[4].drop()
  stop()
  vi.runAllTimers()
  signal('online')
  expect(streams).toHaveLength(5)
})

it('cancels closed stream retries on page hide and never recovers a hidden or replaced stream', () => {
  const { page, streams, signal, stop } = interruptedEvents()
  streams[0].drop()
  signal('pagehide')
  signal('online')
  vi.runAllTimers()
  expect(streams).toHaveLength(1)
  signal('pageshow')
  streams[0].drop()
  vi.runAllTimers()
  expect(streams).toHaveLength(2)
  streams[1].drop()
  page.visibilityState = 'hidden'
  page.dispatchEvent(new Event('visibilitychange'))
  signal('online')
  vi.runAllTimers()
  expect(streams).toHaveLength(2)
  page.visibilityState = 'visible'
  page.dispatchEvent(new Event('visibilitychange'))
  vi.runAllTimers()
  expect(streams).toHaveLength(3)
  stop()
})

it('ends pending backoff on a connectivity signal and gives each new outage its own bounded retries', () => {
  const { streams, signal, stop } = interruptedEvents()
  streams[0].drop()
  signal('online')
  vi.runAllTimers()
  expect(streams).toHaveLength(2)
  for (let i = 1; i <= 4; i++) {
    streams[i].dispatchEvent(new Event('open'))
    streams[i].drop()
    vi.advanceTimersByTime(750)
    expect(streams).toHaveLength(i + 2)
  }
  stop()
})
