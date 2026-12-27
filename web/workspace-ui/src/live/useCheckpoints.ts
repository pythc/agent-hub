import { useCallback, useEffect, useRef, useState } from 'react';
import { request, threadPath, WorkspaceRequestError } from './api';
import { checkpointError, olderCheckpoints } from './checkpoint-history';
import type { Checkpoints, CheckpointTarget } from './contracts';

type Cursor = { before?: string; through?: string };
type HistoryState = {
  page?: Checkpoints;
  revision?: string;
  anchored?: boolean;
  loading?: Cursor;
  problem?: { cursor: Cursor; message: string };
};

// Mounted only while the inspector is visible, keyed by selected conversation.
export function useCheckpoints(conversation: string, revision: string, target?: CheckpointTarget) {
  const [state, setState] = useState<HistoryState>({});
  const inflight = useRef<AbortController>();
  const latestRevision = useRef(revision);
  latestRevision.current = revision;
  const load = useCallback(async (cursor: Cursor = {}) => {
    if (!conversation) return;
    inflight.current?.abort();
    const controller = new AbortController();
    inflight.current = controller;
    const seen = latestRevision.current;
    const query = cursor.before ? '?before=' + encodeURIComponent(cursor.before)
      : cursor.through ? '?through=' + encodeURIComponent(cursor.through) : '';
    setState(previous => ({ ...previous, loading: cursor, problem: undefined }));
    try {
      const page = await request<Checkpoints>(threadPath(conversation, '/checkpoints') + query, { signal: controller.signal });
      if (controller.signal.aborted) return;
      if (cursor.through && page.records.at(-1)?.id !== cursor.through) throw Error('Target checkpoint unavailable');
      if (cursor.before && cursor.before === page.before) throw Error('Repeated checkpoint cursor');
      const revision = seen || latestRevision.current;
      setState(previous => cursor.before && previous.page
        ? { ...previous, page: olderCheckpoints(previous.page, page), loading: undefined }
        : { page, revision, anchored: !!cursor.through });
      return page;
    } catch (error) {
      if (controller.signal.aborted) return;
      const restricted = error instanceof WorkspaceRequestError && (error.status === 403 || error.code === 'conversation_missing');
      setState(previous => ({
        ...(restricted ? {} : previous),
        loading: undefined, problem: { cursor, message: checkpointError(error) },
      }));
    }
  }, [conversation]);

  useEffect(() => {
    void load({ through: target?.point });
    return () => inflight.current?.abort();
  }, [load, target]);
  // The first workspace snapshot can arrive after history. It establishes
  // the baseline, without advertising existing records as new.
  useEffect(() => {
    if (state.page && !state.revision && revision)
      setState(current => current.revision ? current : { ...current, revision });
  }, [state.page, state.revision, revision]);
  return { ...state, load, changed: !!state.page && !!state.revision && !!revision && revision !== state.revision };
}

// Ownership and visibility are checked afresh on every visit. Never leave an
// old point's file options actionable while the new preview is loading.
export function useCheckpointRead<T>(path?: string, delay = 0) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ path: string; data?: T; problem?: string }>();
  useEffect(() => {
    // Returning to a previous selection while the next one is still pending
    // must recheck visibility before exposing the previous result again.
    setResult(previous => previous?.path === path ? previous : undefined);
    if (!path) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      request<T>(path, { signal: controller.signal }).then(data => {
        if (!controller.signal.aborted) setResult({ path, data });
      }, error => {
        if (!controller.signal.aborted) setResult({ path, problem: checkpointError(error) });
      });
    }, delay);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [path, attempt, delay]);
  return {
    ...(result?.path === path ? result : {}),
    retry: () => { setResult(undefined); setAttempt(previous => previous + 1); },
  };
}
