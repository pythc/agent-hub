export class WorkspaceRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) location.assign('/auth');
    throw new WorkspaceRequestError(response.status, data.code ?? 'request_failed',
      typeof data.error === 'string' ? data.error : '操作未完成，请稍后重试。');
  }
  return await response.json() as T;
}

export function command<T>(path: string, data: unknown, method = 'POST'): Promise<T> {
  return request<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
}

export const chat = '/api/chat';
export const threadPath = (id: string, route = '') => chat + '/conversations/' + encodeURIComponent(id) + route;

// Only automatic reads use this backoff. Never retry commands or explicit receipt checks.
export const reconnectDelays = [750, 2000, 5000] as const;

// Idle tabs must not occupy the HTTP/1.1 connections needed by snapshots and settings.
// These streams carry invalidations only. Each subscriber refreshes its snapshot on open.
export function visibleEvents(path: string, subscribe: (stream: EventSource) => void) {
  let stream: EventSource | undefined;
  let retry: number | undefined;
  let failures = 0;
  let suspended = false;
  const close = () => {
    if (retry !== undefined) window.clearTimeout(retry);
    retry = undefined;
    failures = 0;
    const previous = stream;
    stream = undefined;
    previous?.close();
  };
  const sync = () => {
    if (suspended || document.visibilityState !== 'visible') return close();
    if (stream || retry !== undefined) return;
    const source = new EventSource(path);
    stream = source;
    source.addEventListener('open', () => { if (stream === source) failures = 0; });
    source.addEventListener('error', () => {
      // CONNECTING already has a browser retry. An HTTP 503 instead leaves
      // the source permanently CLOSED, even after connectivity returns.
      if (stream !== source || source.readyState !== EventSource.CLOSED) return;
      stream = undefined;
      const delay = reconnectDelays[failures++];
      if (delay !== undefined) retry = window.setTimeout(() => { retry = undefined; sync(); }, delay);
    });
    subscribe(source);
  };
  const hide = () => { suspended = true; close(); };
  const show = () => { suspended = false; sync(); };
  const online = () => { if (!stream) { close(); sync(); } };
  document.addEventListener('visibilitychange', sync);
  window.addEventListener('pagehide', hide);
  window.addEventListener('pageshow', show);
  window.addEventListener('online', online);
  sync();
  return () => {
    document.removeEventListener('visibilitychange', sync);
    window.removeEventListener('pagehide', hide);
    window.removeEventListener('pageshow', show);
    window.removeEventListener('online', online);
    hide();
  };
}

export const preferences = {
  read<T>(name: string, fallback: T): T {
    try { return JSON.parse(localStorage.getItem('roppo-workspace:' + name) ?? 'null') ?? fallback; }
    catch { return fallback; }
  },
  write(name: string, value: unknown) {
    try { localStorage.setItem('roppo-workspace:' + name, JSON.stringify(value)); }
    catch { /* Preferences are optional when storage is restricted. */ }
  },
};
