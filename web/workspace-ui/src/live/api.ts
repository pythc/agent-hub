export class WorkspaceRequestError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) {
    super(message);
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, { credentials: 'same-origin', ...init });
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) location.assign('/account');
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
