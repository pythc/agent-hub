import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { request, WorkspaceRequestError } from './api.ts';
import type { PeerCommand, PeerDevice, PeerGrant, PeerInventory, PeerOffer, PeerReceipt, PeerReceiptPage, PeerSnapshot, PeerTranscript } from './station.ts';

type PeerResponse<C extends PeerCommand> =
  C extends { action: 'invite' } ? { grant: PeerGrant; invitation: string } :
  C extends { action: 'preview' } ? PeerOffer :
  C extends { action: 'pair' } ? PeerDevice :
  C extends { action: 'decide' | 'revoke' } ? PeerGrant :
  C extends { action: 'forget' } ? { ok: true } :
  C extends { action: 'refresh' } ? PeerSnapshot :
  C extends { action: 'receipt_history' } ? PeerReceiptPage :
  C extends { action: 'export_receipt' } ? { proof: string } :
  C extends { action: 'view' } ? PeerTranscript : PeerReceipt;

function localRequest<T>(signal: AbortSignal, cmd?: PeerCommand) {
  // Firefox sends Origin: null on same-origin mode POSTs under no-referrer.
  // CORS mode keeps the Origin header. Pin all requests to this host,
  // reject redirects and keep pairing data in the body.
  const endpoint = new URL('/api/settings/roppo-peers', location.origin);
  if (endpoint.origin !== location.origin) throw new Error('Expected a local Roppo endpoint');
  return request<T>(endpoint.href, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
    cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    credentials: 'same-origin', mode: cmd ? 'cors' : 'same-origin',
    ...(cmd && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(cmd) }),
  });
}
export const readPeers = (signal: AbortSignal) => localRequest<PeerInventory>(signal);
export const actOnPeer = <C extends PeerCommand>(cmd: C, signal: AbortSignal) =>
  localRequest<PeerResponse<C>>(signal, cmd);

function errorCode(error: unknown) {
  if (!(error instanceof WorkspaceRequestError)) return 'peer_connection';
  if (error.code === 'request_failed' && error.status === 404) return 'peer_unsupported';
  return error.code;
}

type Reading<T> = { key: string; value?: T; problem?: string; checked?: number; loading?: boolean };

// The caller supplies a key covering the peer and conversation. Only read operations are polled.
export function usePeerRead<T>(key: string | undefined, read: (signal: AbortSignal) => Promise<T>, delay?: (result: T) => number | undefined) {
  const [reading, set] = useState<Reading<T>>();
  const [version, reload] = useReducer((v: number) => v + 1, 0);
  const config = useRef({ read, delay });
  useLayoutEffect(() => { config.current = { read, delay }; });
  useLayoutEffect(() => {
    if (!key) { set(undefined); return; }
    const resource = key;
    let timer: number | undefined;
    let controller: AbortController | undefined;
    function pause() {
      window.clearTimeout(timer);
      controller?.abort();
    }
    async function sync(background = false) {
      pause();
      if (document.visibilityState !== 'visible') return;
      controller = new AbortController();
      const { signal } = controller;
      if (!background) set(previous => previous?.key === resource
        ? { ...previous, loading: true } : { key: resource, loading: true });
      try {
        const value = await config.current.read(signal);
        if (signal.aborted) return;
        set({ key: resource, value, checked: Date.now() });
        const ms = config.current.delay?.(value);
        if (ms) timer = window.setTimeout(() => void sync(true), ms);
      } catch (error) {
        if (!signal.aborted) set({ key: resource, problem: errorCode(error) });
      }
    }
    const visibility = () => { void sync(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('pagehide', pause);
    window.addEventListener('pageshow', visibility);
    visibility();
    return () => {
      pause();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pagehide', pause);
      window.removeEventListener('pageshow', visibility);
    };
  }, [key, version]);
  const reset = useCallback(() => { set(undefined); reload(); }, []);
  const current = reading?.key === key ? reading : undefined;
  return { ...current, loading: !!key && (!current || !!current.loading), reload, reset };
}

// A click may start one request. No retries, and no late result may change a different panel.
export function usePeerAction() {
  const active = useRef<AbortController>();
  const [busy, setBusy] = useState<PeerCommand['action']>();
  const [problem, setProblem] = useState<string>();
  useLayoutEffect(() => () => {
    active.current?.abort();
    active.current = undefined;
  }, []);
  const run = useCallback(async <C extends PeerCommand>(cmd: C, done: (result: PeerResponse<C>) => void, failed?: (code: string) => void) => {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setBusy(cmd.action);
    setProblem(undefined);
    try {
      const result = await actOnPeer(cmd, controller.signal);
      if (!controller.signal.aborted) done(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        const code = errorCode(error);
        if (failed) failed(code);
        else setProblem(code);
      }
    } finally {
      if (!controller.signal.aborted) {
        active.current = undefined;
        setBusy(undefined);
      }
    }
  }, []);
  const clear = useCallback(() => setProblem(undefined), []);
  const cancel = useCallback(() => {
    if (!active.current) return;
    active.current.abort();
    active.current = undefined;
    setBusy(undefined);
    setProblem(undefined);
  }, []);
  return { busy, problem, run, clear, cancel };
}

export function usePeerTime(period: number, enabled = true, deadline?: number) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!enabled) return;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      const next = Date.now();
      setNow(next);
      const remaining = deadline === undefined ? period : deadline - next;
      if (remaining > 0 && document.visibilityState === 'visible') {
        timer = window.setTimeout(update, Math.min(remaining, period));
      }
    };
    document.addEventListener('visibilitychange', update);
    update();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', update);
    };
  }, [period, enabled, deadline]);
  return now;
}
