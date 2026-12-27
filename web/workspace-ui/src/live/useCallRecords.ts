import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { request, threadPath, WorkspaceRequestError } from './api';
import type { CallDetail, CallPage, CallRecord } from './call-details';
import type { CallTarget } from './call-view';
import { emptyFilters, historyRequest, mergePage, type Filters, type HistoryCursor, type Scope } from './call-history';

type Status = 'loading' | 'ready' | 'missing' | 'error';
type Loaded<T> = { key: string; data?: T; status: Status };
interface History { calls: CallDetail[]; next?: HistoryCursor }

const failed = (err: unknown): Status =>
  err instanceof WorkspaceRequestError && [401, 403, 404, 410].includes(err.status) ? 'missing' : 'error';

function useRefresh(active: boolean, running: boolean, onRefresh: () => void) {
  useEffect(() => {
    if (!active) return;
    const refresh = () => {
      if (document.visibilityState === 'visible') onRefresh();
    };
    document.addEventListener('visibilitychange', refresh);
    const timer = running ? window.setInterval(refresh, 3_000) : undefined;
    return () => {
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(timer);
    };
  }, [active, running, onRefresh]);
}

export function useCallRecord(conversationId: string, id: string | undefined, active: boolean, revision: string,
  runId?: string, taskId?: string) {
  const path = id ? threadPath(conversationId, '/calls?call=' + encodeURIComponent(id) + '&toolCommands=1' +
    (taskId ? '&task=' + encodeURIComponent(taskId) : '')) : '';
  const [loaded, setLoaded] = useState<Loaded<CallRecord>>();
  const value = loaded?.key === path ? loaded : undefined;
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt(n => n + 1), []);
  useRefresh(active && !!path && value?.status !== 'loading', value?.data?.call.state === 'running', refresh);
  // The sheet stays mounted on Back and while reviewing a linked delivery.
  // A command needs a fresh owner check before the detail is shown again.
  const commandKey = loaded?.data?.call.shellCommand ? loaded.key : undefined;
  useEffect(() => {
    if (!commandKey) return;
    const conceal = () => {
      if (!active || commandKey !== path || document.hidden) {
        setLoaded(prev => prev?.key === commandKey ? undefined : prev);
      }
    };
    conceal();
    if (!active || commandKey !== path) return;
    document.addEventListener('visibilitychange', conceal);
    return () => document.removeEventListener('visibilitychange', conceal);
  }, [active, commandKey, path]);
  useEffect(() => {
    if (!active || !path) return;
    const controller = new AbortController();
    const { signal } = controller;
    setLoaded(prev => ({ key: path, status: 'loading', data: prev?.key === path ? prev.data : undefined }));
    request<CallRecord>(path, { signal, cache: 'no-store' }).then(data => {
      if (signal.aborted) return;
      if (data.call.id !== id || data.call.kind !== 'tool' || (runId && data.call.runId !== runId)) {
        setLoaded({ key: path, status: 'missing' });
        return;
      }
      setLoaded({ key: path, data, status: 'ready' });
    }).catch(error => {
      // Never keep an old command visible after a revoked authorization.
      if (!signal.aborted) setLoaded({ key: path, status: failed(error) });
    });
    return () => controller.abort();
  }, [active, path, attempt, revision, id, runId]);
  return { data: value?.data, status: value?.status ?? 'loading', refresh };
}

export function useCallHistory(target: CallTarget, scope: Scope, active: boolean, live: boolean, filters: Filters) {
  // Groups page through an explicit ID list. A local filter change must
  // neither refetch that list nor interrupt loading its next page.
  const { status, related, tool } = scope === 'group' ? emptyFilters : filters;
  const selection = useMemo(() => ({ status, related, tool }), [status, related, tool]);
  const first = useMemo(() => historyRequest(target, scope, undefined, selection), [target, scope, selection]);
  const key = first?.path ?? '';
  const [loaded, setLoaded] = useState<Loaded<History>>();
  const value = loaded?.key === key ? loaded : undefined;
  const inflight = useRef<AbortController>();
  // Revalidate the pages already read when returning from a delivery. Loading
  // only the first page loses both the prior selection and its scroll anchor.
  const depth = useRef({ key: '', pages: 0 });
  const load = useCallback((cursor?: HistoryCursor) => {
    if (!active || !first) return;
    inflight.current?.abort();
    const controller = inflight.current = new AbortController();
    const { signal } = controller;
    const prior = depth.current.key === key ? depth.current.pages : 0;
    setLoaded(prev => ({ key, status: 'loading', data: prev?.key === key ? prev.data : undefined }));
    const read = async () => {
      let pages = 0;
      let calls: CallDetail[] = [];
      let next = cursor;
      do {
        const query = next ? historyRequest(target, scope, next, selection) : first;
        if (!query) break;
        const page = await request<CallPage>(query.path, { signal, cache: 'no-store' });
        if (signal.aborted) return;
        calls = mergePage(calls, page, query.forward);
        next = query.next ?? (page.after ? { after: page.after } : page.before ? { before: page.before } : undefined);
        pages++;
      } while (!cursor && pages < prior && next);
      depth.current = { key, pages: cursor ? prior + pages : pages };
      setLoaded(prev => {
        const existing = cursor && prev?.key === key ? prev.data : undefined;
        return { key, status: 'ready', data: {
          calls: existing ? mergePage(existing.calls, { calls }, first.forward) : calls, next,
        } };
      });
    };
    read().catch(error => {
      if (signal.aborted) return;
      const status = failed(error);
      setLoaded(prev => ({ key, status, data: status === 'error' && cursor && prev?.key === key ? prev.data : undefined }));
    });
  }, [active, first, key, scope, target, selection]);

  useEffect(() => {
    load();
    return () => inflight.current?.abort();
  }, [load]);
  const calls = value?.data?.calls;
  // Automatic polling is limited to one page. Each individual drill-down
  // revalidates its own ID even if the timeline has been paginated.
  const running = (live && scope !== 'group') || !!calls?.some(call => call.state === 'running');
  useRefresh(active && value?.status !== 'loading', running && depth.current.pages <= 1, load);
  return {
    calls, forward: first?.forward, status: first ? value?.status ?? 'loading' : 'missing', reload: () => load(),
    more: value?.data?.next ? () => load(value.data?.next) : undefined,
  };
}
