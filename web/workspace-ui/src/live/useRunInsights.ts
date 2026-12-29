import { useEffect, useRef, useState } from 'react';
import type { RunInsights } from '../../../../src/chat-insight-contract';
import { request, threadPath, WorkspaceRequestError } from './api';

interface Reading {
  key: string;
  value?: RunInsights;
  loading?: boolean;
  failed?: boolean;
  missing?: boolean;
}

/** One reader per displayed turn. Coalesce streamed revisions, but never postpone a
 * pending refresh indefinitely or display a previous turn after navigation. */
export function useRunInsights(conversationId: string, runId: string, revision: string, refresh: number) {
  const key = conversationId && runId ? threadPath(conversationId, '/insights?run=' + encodeURIComponent(runId)) : '';
  const [reading, setReading] = useState<Reading>();
  const feed = useRef<(immediate?: boolean) => void>();
  useEffect(() => {
    if (!key) return;
    let closed = false;
    let queued = false;
    let due = 0;
    let timer: number | undefined;
    let active: AbortController | undefined;
    const load = async () => {
      timer = undefined;
      queued = false;
      active = new AbortController();
      const timeout = window.setTimeout(() => active?.abort(), 15_000);
      due = performance.now() + 500;
      setReading(old => ({key, loading: true, value: old?.key === key ? old.value : undefined}));
      try {
        const value = await request<RunInsights>(key, {signal: active.signal});
        // Reject a mismatched or incomplete host response before rendering its rows.
        if (value?.runId !== runId || !Array.isArray(value.tools?.groups) || !Array.isArray(value.tools?.phases) ||
            !Array.isArray(value.usage?.models) || !value.usage.models.every(model => Array.isArray(model?.samples))) {
          throw Error('Unexpected turn');
        }
        if (!closed) setReading({key, value});
      } catch (error) {
        const missing = error instanceof WorkspaceRequestError && error.code === 'run_missing';
        if (!closed) setReading({key, missing, failed: !missing});
      } finally {
        window.clearTimeout(timeout);
        active = undefined;
        if (!closed && queued) schedule();
      }
    };
    const schedule = (immediate = false) => {
      if (immediate) due = 0;
      if (active) { queued = true; return; }
      if (timer !== undefined && !immediate) return;
      window.clearTimeout(timer);
      timer = window.setTimeout(load, Math.max(0, due - performance.now()));
    };
    feed.current = schedule;
    return () => {
      closed = true;
      window.clearTimeout(timer);
      active?.abort();
      feed.current = undefined;
    };
  }, [key, runId]);
  useEffect(() => { feed.current?.(true); }, [key, refresh]);
  useEffect(() => { feed.current?.(); }, [revision]);

  return reading?.key === key ? reading : {key, loading: !!key};
}
