import type { WorkEntry, WorkPage } from '../../../shared/task-center.ts';
import { callNeedsAttention, callOutcome, type CallOutcome } from '../../../../src/chat-insight-contract.ts';
import { receiptMetadata, visibleCall, type ObservedCall } from './call-observation.ts';

export interface ResultSnapshot {
  messages: {
    id: string; runId: string; role: string; text: string; status?: string;
    speaker?: { kind: string }; recipient?: object; opening?: boolean; commentary?: boolean; imageShare?: string;
    fileChanges?: unknown[]; deliveries?: unknown[]; decision?: object; steeringState?: 'received' | 'entered';
  }[];
  calls: ObservedCall[];
  reply?: { runId: string; state: string } | null;
  workflowResults?: Record<string, unknown[]>;
  publicPlans?: { runId: string; steps: unknown[] }[];
}

export type ReplyResult = { runId: string; changed: boolean; delivered: boolean; note?: string };

// An execution observation may precede a final decision or a reconciled receipt.
const alertText: Partial<Record<CallOutcome, string>> = {
  failed: '有调用失败', partial: '有调用部分完成', interrupted: '有调用中断', denied: '有调用被拒绝',
  uncertain: '调用时未确认结果', cancelled: '有调用已取消', pending: '调用曾等待审批',
};

/** A single link on the latest public reply. Snapshots are paged, so don't
 * claim totals (or success) here. The opened result uses the complete turn. */
export function resultLinks(view?: ResultSnapshot | null) {
  const links = new Map<string, ReplyResult>();
  if (!view) return links;
  const runs = new Map<string, ReplyResult>();
  const mark = (runId: string) => {
    const info = runs.get(runId) ?? { runId, changed: false, delivered: false };
    runs.set(runId, info);
    return info;
  };
  for (const call of view.calls) {
    if (!visibleCall(call)) continue;
    const info = mark(call.runId);
    const state = callOutcome({ ...call, ...receiptMetadata(call) });
    if (!callNeedsAttention(state)) continue;
    const note = alertText[state];
    info.note = info.note && info.note !== note ? '有调用需留意' : note;
  }
  for (const plan of view.publicPlans ?? []) if (plan.steps.length) mark(plan.runId);
  const last = new Map<string, string>();
  for (const m of view.messages) {
    if (m.role === 'user' && m.steeringState) mark(m.runId);
    if (m.role !== 'assistant' || m.commentary || m.opening || m.status !== 'complete') continue;
    if (m.fileChanges?.length) mark(m.runId).changed = true;
    if (m.recipient) continue;
    if (m.deliveries?.length) mark(m.runId).delivered = true;
    if (view.workflowResults?.[m.id]?.length) mark(m.runId);
    if (m.speaker?.kind !== 'worker' && !m.imageShare && !m.decision && m.text.trim()) last.set(m.runId, m.id);
  }
  for (const [run, id] of last) {
    const summary = runs.get(run);
    if (summary && view.reply?.runId !== run) links.set(id, summary);
  }
  return links;
}

export const workKey = (item: WorkEntry) => JSON.stringify([item.conversationId, item.kind, item.id]);

export function mergeWorkPage(previous: WorkPage | undefined, page: WorkPage): WorkPage {
  if (!previous) return page;
  const visible = new Set(page.conversations.map(c => c.id));
  const items = new Map<string, WorkEntry>();
  for (const item of [...previous.items, ...page.items])
    if (visible.has(item.conversationId)) items.set(workKey(item), item);
  return { ...page, items: [...items.values()] };
}
