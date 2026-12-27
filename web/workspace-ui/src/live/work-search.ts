import { useEffect, useRef, useState } from 'react';
import type { WorkSearchHit, WorkSearchPage, WorkSearchView } from '../../../shared/work-search';
import { chat, request, WorkspaceRequestError } from './api';
import { useReviewActive } from './review-navigation';

export type WorkFilters = { view: WorkSearchView; q: string; conversation: string };

export function recordKey(hit: WorkSearchHit) {
  const id = hit.kind === 'patch' ? hit.patchId : hit.kind === 'delivery' ? hit.deliveryId
    : hit.kind === 'upload' ? hit.attachmentId : hit.kind === 'run' ? hit.runId : hit.callId;
  return JSON.stringify([hit.conversationId, hit.kind, id]);
}

export function appendRecords(current: WorkSearchHit[], more: WorkSearchHit[]) {
  const seen = new Set(current.map(recordKey));
  const added = more.filter(hit => {
    const key = recordKey(hit);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return [...current, ...added];
}

// Render the list under a fresh key for each filter and access scope. Aborting
// alone is insufficient when an older response finishes during JSON decoding.
export function useWorkResults({ view, q, conversation }: WorkFilters) {
  const active = useReviewActive();
  const [page, setPage] = useState<WorkSearchPage>();
  const [failure, setFailure] = useState<'changed' | 'read' | 'denied'>();
  const [cursor, setCursor] = useState<string | null>('');
  const pending = cursor !== null;
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  const paged = useRef(false);
  const wasActive = useRef(active);
  // A selected process can finish while its call is open. Recheck the first
  // page on Back without polling the archive or discarding older pages.
  useEffect(() => {
    const back = active && !wasActive.current;
    wasActive.current = active;
    if (back && visible && !pending && !failure && !paged.current &&
        page?.items.some(hit => hit.kind === 'call' && (hit.command?.state === 'running' || hit.command?.state === 'starting')))
      setCursor('');
  }, [active, visible, pending, failure, page]);
  useEffect(() => {
    const update = () => {
      const shown = document.visibilityState === 'visible';
      setVisible(shown);
      if (!shown) {
        // A host may withdraw a file or clear history while the tab is hidden.
        setPage(undefined);
        setFailure(undefined);
        setCursor('');
      }
    };
    document.addEventListener('visibilitychange', update);
    return () => document.removeEventListener('visibilitychange', update);
  }, []);
  useEffect(() => {
    if (!active || !visible || cursor === null) return;
    const controller = new AbortController();
    const { signal } = controller;
    const timer = window.setTimeout(async () => {
      try {
        const result = await request<WorkSearchPage>(chat + '/work-search', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, signal, cache: 'no-store',
          body: JSON.stringify({ view, q: q || undefined, conversation: conversation || undefined, before: cursor || undefined }),
        });
        if (signal.aborted) return;
        paged.current = !!cursor;
        setPage(previous => !cursor || !previous ? result : { ...result, items: appendRecords(previous.items, result.items) });
      } catch (error) {
        if (signal.aborted) return;
        const issue = error instanceof WorkspaceRequestError ? error : undefined;
        const changed = issue?.code === 'work_search_changed' || issue?.code === 'work_search_cursor';
        const denied = issue && [401, 403, 404, 410].includes(issue.status);
        if (changed || denied) setPage(undefined);
        setFailure(denied ? 'denied' : changed ? 'changed' : 'read');
      } finally {
        if (!signal.aborted) setCursor(null);
      }
    }, q && !cursor ? 240 : 0);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [active, visible, view, q, conversation, cursor]);

  return { page, pending, failure, load: (before = '') => {
    if (pending) return;
    setFailure(undefined);
    if (!before) setPage(undefined);
    setCursor(before);
  } };
}
