import type { Snapshot } from './contracts';

export type HistoryWindow = Pick<Snapshot, 'messages' | 'calls' | 'hasMore'>;
export const emptyHistory: HistoryWindow = { messages: [], calls: [], hasMore: true };

export function unionById<T extends { id: string }>(older: T[], newer: T[]): T[] {
  if (!older.length) return newer;
  if (!newer.length) return older;
  return [...new Map([...older, ...newer].map(value => [value.id, value])).values()];
}

export function joinHistory(older: HistoryWindow, newer: HistoryWindow): HistoryWindow {
  return {
    messages: unionById(older.messages, newer.messages).slice().sort((a, b) => a.sequence - b.sequence),
    calls: unionById(older.calls, newer.calls),
    hasMore: older.hasMore,
  };
}

// An original message can be thousands of turns away. Keep the gap explicit
// and load intervening pages only when requested.
export function historyGap(anchor: HistoryWindow | undefined, recent: HistoryWindow) {
  const end = anchor?.messages.at(-1)?.sequence;
  const start = recent.messages[0]?.sequence;
  if (end === undefined || start === undefined || start <= end + 1 || !recent.hasMore) return;
  const after = anchor?.messages.findLast(message => !message.commentary && !message.opening);
  return after && { after: after.id, before: start };
}
