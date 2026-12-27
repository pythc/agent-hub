import type { CallDetail, CallPage } from './call-details';
import { callSubject } from '../../../../src/chat-insight-contract.ts';
import type { Call, Snapshot } from './contracts';
import type { CallTarget } from './call-view';
import { threadPath } from './api';
import { needsAttention, outcome, type Outcome } from './call-summary';

export interface Filters {
  term: string;
  status: Outcome | 'attention' | '';
  actor: string;
  tool: string;
  exactTarget: string;
  related: string;
  start: string;
  end: string;
}

export const emptyFilters: Filters = { term: '', status: '', actor: '', tool: '', exactTarget: '', related: '', start: '', end: '' };
export { callSubject };
export const actorKey = (call: CallDetail) => call.agentId ?? (call.workerId ? 'worker:' + call.workerId : 'lead');

export function filterCalls(rows: readonly CallDetail[], filters: Filters, display: (call: CallDetail) => string) {
  const term = filters.term.trim().toLocaleLowerCase();
  const start = filters.start ? new Date(filters.start).getTime() : -Infinity;
  // The picker resolves to minutes. Include the entire selected last minute.
  const end = filters.end ? new Date(filters.end).getTime() + 60_000 : Infinity;
  return rows.filter(call => {
    if (filters.actor && actorKey(call) !== filters.actor) return false;
    if (filters.tool && call.name !== filters.tool) return false;
    // Same target is only a navigation aid. Labels are not retry identifiers.
    if (filters.exactTarget && callSubject(call) !== filters.exactTarget) return false;
    if (filters.status === 'attention' ? !needsAttention(outcome(call)) :
      filters.status && outcome(call) !== filters.status) return false;
    if (call.startedAt < start || call.startedAt >= end) return false;
    return !term || [call.name, call.action, call.target, call.trace?.label, call.trace?.sites?.join(' '),
      call.id, display(call)].some(value => value?.toLocaleLowerCase().includes(term));
  });
}

export type Scope = 'task' | 'group' | 'run' | 'conversation';
export type HistoryCursor = { before: string } | { after: string } | { offset: number };
type Selection = Pick<Filters, 'status' | 'related' | 'tool'>;

// Incomplete group links fail closed instead of opening the whole thread.
export function initialScope(target: CallTarget): Scope {
  return target.taskId !== undefined ? 'task' : target.callIds !== undefined ? 'group' :
    target.runId !== undefined ? 'run' : 'conversation';
}

/** Group requests retain every distinct host call, even with identical targets.
 * Never use a pathname or provider call id as the database cursor. */
export function historyRequest(target: CallTarget, scope: Scope, cursor?: HistoryCursor, selection?: Selection) {
  const args = new URLSearchParams();
  if (scope === 'task') {
    if (!target.taskId) return;
    args.set('task', target.taskId);
  } else if (scope !== 'conversation') {
    if (!target.runId) return;
    args.set('run', target.runId);
  }
  let next: HistoryCursor | undefined;
  let forward = scope === 'group';
  if (scope === 'group') {
    const ids = [...new Set(target.callIds)];
    const offset = cursor && 'offset' in cursor ? cursor.offset : 0;
    const group = ids.slice(offset, offset + 100);
    if (!group.length) return;
    args.set('ids', group.join(','));
    if (offset + group.length < ids.length) next = { offset: offset + group.length };
  } else {
    const { status, related, tool } = selection ?? { status: target.attention ? 'attention' : '', tool: target.tool, related: '' };
    if (status) args.set('status', status);
    if (related) args.set('related', related);
    else if (tool) args.set('tool', tool);
    forward = !!(status || related || tool);
    if (cursor) {
      if (forward && 'after' in cursor) args.set('after', cursor.after);
      else if (!forward && 'before' in cursor) args.set('before', cursor.before);
      else return;
    }
  }
  return { path: threadPath(target.conversationId, '/calls') + (args.size ? '?' + args : ''), next, forward };
}

export function mergePage(existing: readonly CallDetail[], page: CallPage, forward: boolean) {
  // Groups and filtered investigations advance in time. Ordinary history
  // pages load earlier calls. Keep the host's tie order for both directions.
  const rows = forward ? [...existing, ...page.calls] : [...page.calls, ...existing];
  return [...new Map(rows.map(row => [row.id, row])).values()];
}

/** A Direct snapshot carries the complete call set for each included run,
 * including background agents. A fresh page can also remove a corrected
 * approval. Never restore the old pending state from an overlapping page. */
export function mergeChatCalls(page: Snapshot, older: readonly Call[]) {
  if (page.conversation.executionMode !== 'direct') return page.calls;
  const runs = new Set(page.messages.map(message => message.runId));
  if (page.run) runs.add(page.run.id);
  for (const item of page.backgroundRuns ?? []) runs.add(item.id);
  const stale = older.filter(call => !runs.has(call.runId));
  return [...new Map([...stale, ...page.calls].map(call => [call.id, call])).values()];
}
