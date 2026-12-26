import { useCallback, useEffect, useRef, useState } from 'react';
import { request, WorkspaceRequestError } from './api';

/** Keep one request in flight per visible reading, and catch up if a revision arrives meanwhile. */
export function useContextReading<T>(path: string | undefined, revision: string, ...scope: (string | undefined)[]) {
  // The URL can stay the same while the user changes model or connection.
  // Invalidate those readings immediately, while preserving usage across stream updates.
  const key = JSON.stringify([path, ...scope]);
  const [reading, setReading] = useState<{ key: string; value?: T; failed?: boolean }>();
  const feed = useRef<{ key: string; refresh: () => Promise<void> }>();
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let dirty = false;
    let task: Promise<void> | undefined;
    const refresh = () => {
      dirty = true;
      task ??= (async () => {
        while (dirty && !controller.signal.aborted) {
          dirty = false;
          try {
            const value = await request<T>(path, { signal: controller.signal });
            if (!controller.signal.aborted) setReading({ key, value });
          } catch (error) {
            if (controller.signal.aborted) throw error;
            // A transient failure can show a labeled, same-scope reading. Discard it
            // outright if the server no longer recognizes this model or permission.
            const retain = !(error instanceof WorkspaceRequestError) || error.status >= 500;
            setReading(last => ({key, failed: true, value: retain && last?.key === key ? last.value : undefined}));
            if (!dirty) throw error;
          }
        }
      })().finally(() => { task = undefined; });
      return task;
    };
    feed.current = { key, refresh };
    return () => {
      controller.abort();
      feed.current = undefined;
    };
  }, [path, key]);

  const refresh = useCallback(async () => {
    if (feed.current?.key === key) await feed.current.refresh();
  }, [key]);

  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh, revision]);

  const current = reading?.key === key ? reading : undefined;
  return { value: current?.value, failed: !!current?.failed, refresh };
}
