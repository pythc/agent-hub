import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { ComparisonPage } from '../../../shared/run-comparison';
import { chat, request, WorkspaceRequestError } from './api';
import { useReviewActive } from './review-navigation';

export function useComparisonHistory(conversation: string | undefined, since: number | undefined) {
  const active = useReviewActive();
  const scope = JSON.stringify([conversation, since]);
  const [data, setData] = useState<{scope: string; page: ComparisonPage}>();
  // Do not seed a new range or its default input group from the previous response,
  // even on the render before the layout effect aborts that request.
  const page = active && data?.scope === scope ? data.page : undefined;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<'more' | 'open' | 'withdrawn'>();
  const inFlight = useRef<AbortController>();
  const visiblePages = useRef(1);
  const load = useCallback(async (previous?: ComparisonPage) => {
    inFlight.current?.abort();
    const abort = new AbortController();
    inFlight.current = abort;
    const { signal } = abort;
    setBusy(true);
    setError(undefined);
    const params = new URLSearchParams();
    if (conversation) params.set('conversation', conversation);
    if (since) params.set('since', String(since));
    const rows = (previous?.rows ?? []).slice();
    const known = new Set(rows.map(row => row.runId));
    let next = previous?.next;
    const pages = previous ? 1 : visiblePages.current;
    try {
      for (let i = 0; i < pages; ++i) {
        if (next) params.set('before', next);
        const result = await request<ComparisonPage>(chat + '/run-comparisons?' + params, { signal });
        if (signal.aborted) return;
        for (const row of result.rows) if (!known.has(row.runId)) {
          rows.push(row);
          known.add(row.runId);
        }
        next = result.next;
        if (!next) break;
      }
      if (previous) visiblePages.current++;
      setData({ scope, page: { rows, next } });
    } catch (err) {
      if (signal.aborted) return;
      const denied = err instanceof WorkspaceRequestError && [401, 403, 404, 409, 410].includes(err.status);
      if (denied || !previous) setData(undefined);
      setError(denied ? 'withdrawn' : previous ? 'more' : 'open');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }, [conversation, since, scope]);

  useLayoutEffect(() => { visiblePages.current = 1; }, [conversation, since]);
  useLayoutEffect(() => {
    setData(undefined);
    setError(undefined);
    if (active) void load();
    return () => inFlight.current?.abort();
  }, [active, load]);
  return { page, error, busy, refresh: () => load(), more: () => page?.next && load(page) };
}
