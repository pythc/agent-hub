import { useCallback, useEffect, useRef, useState } from 'react';
import { request } from './api';

/** Keep one request in flight per visible reading, and catch up if a revision arrives meanwhile. */
export function useContextReading<T>(path: string | undefined, revision: string) {
  const [reading, setReading] = useState<{ path: string; value: T }>();
  const feed = useRef<{ path: string; refresh: () => Promise<void> }>();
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
          const value = await request<T>(path, { signal: controller.signal });
          if (!controller.signal.aborted) setReading({ path, value });
        }
      })().finally(() => { task = undefined; });
      return task;
    };
    feed.current = { path, refresh };
    return () => {
      controller.abort();
      feed.current = undefined;
    };
  }, [path]);

  const refresh = useCallback(async () => {
    if (feed.current?.path === path) await feed.current?.refresh();
  }, [path]);

  useEffect(() => {
    void refresh().catch(() => {});
  }, [refresh, revision]);

  return { value: reading?.path === path ? reading?.value : undefined, refresh };
}
