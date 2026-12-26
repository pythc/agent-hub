import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { request, threadPath } from './api';
import type { Snapshot } from './contracts';
import { emptyHistory, joinHistory, historyGap, type HistoryWindow } from './history-window';

function page(snapshot: Snapshot): HistoryWindow {
  const { messages, calls, hasMore } = snapshot;
  return { messages, calls, hasMore: hasMore && messages.length > 0 };
}

export function useConversationHistory(selected: string, current?: Snapshot) {
  const [recent, setRecent] = useState(emptyHistory);
  const [anchor, setAnchor] = useState<HistoryWindow>();
  const [loading, setLoading] = useState(false);
  const pending = useRef<AbortController>();

  const reset = useCallback(() => {
    pending.current?.abort();
    pending.current = undefined;
    setLoading(false);
    setRecent(emptyHistory);
    setAnchor(undefined);
  }, []);
  useLayoutEffect(() => () => pending.current?.abort(), [selected]);
  const history = useMemo(() => anchor ? joinHistory(anchor, recent) : recent, [anchor, recent]);
  const head = recent.messages.length ? recent : current;
  const gap = head && historyGap(anchor, head);
  const first = history.messages[0] ?? current?.messages[0];
  const canLoadOlder = !!first && (history.messages.length ? history.hasMore : !!current?.hasMore);

  const read = useCallback(async (params: URLSearchParams, commit: (data: HistoryWindow) => void) => {
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    setLoading(true);
    try {
      params.set('toolCommands', '1');
      const data = await request<Snapshot>(threadPath(selected) + '?' + params, { signal: controller.signal });
      if (!controller.signal.aborted && data.conversation.id === selected) commit(page(data));
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (pending.current === controller) {
        pending.current = undefined;
        setLoading(false);
      }
    }
  }, [selected]);

  const loadOlder = useCallback(async () => {
    if (!canLoadOlder || !first || pending.current) return;
    await read(new URLSearchParams({ before: String(first.sequence) }), data => {
      if (anchor) setAnchor(joinHistory(data, anchor));
      else setRecent(previous => joinHistory(data, previous));
    });
  }, [anchor, canLoadOlder, first, read]);

  const locateMessage = useCallback((id: string) =>
    read(new URLSearchParams({ around: id }), data => {
      if (data.messages.some(message => message.id === id)) setAnchor(data);
    }), [read]);

  const loadGap = async () => {
    if (!gap || pending.current) return;
    await read(new URLSearchParams({ before: String(gap.before) }), data => {
      const next = joinHistory(data, recent);
      if (!historyGap(anchor, next) && anchor) {
        setRecent(joinHistory(anchor, next));
        setAnchor(undefined);
      } else setRecent(next);
    });
  };
  return { reset, earlier: history.messages, earlierCalls: history.calls, canLoadOlder, loadingEarlier: loading,
    loadOlder, locateMessage, gapAfter: gap?.after, loadGap };
}
