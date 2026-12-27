import { request, threadPath } from './api';
import type { PeerReceipt } from './station';
import type { Approval } from './request-cards';
import type { ScheduleOrigin } from '../../../shared/delivery-evidence';
import type { WorkCheckRound, WorkEntry, WorkResult } from '../../../shared/task-center';

export type RequestRecord = { createdAt?: number } & (
  | { kind: 'approval'; peer?: PeerReceipt; peerCallId?: string; localReceipts?: boolean; request: Approval & { runId: string; executionState?: string; executionRecorded?: false; answerText?: string } }
    & { decision?: { state: 'approved' | 'denied' | 'answered'; at: number }; executionEndedAt?: number }
  | { kind: 'choice'; answeredAt?: number; decision: { question: string; options: { label: string; detail?: string }[];
      defaultOption?: string; answer?: string; replyRunId?: string } }
  | { kind: 'file'; name: string; runId?: string; published?: boolean; schedule?: ScheduleOrigin;
      review: { fileId: string; state: string; notice?: string; resolvedAt?: number }; text?: string }
  | { kind: 'question'; question: {
      question: string; summary: string; status: string; runId: string; version: string; expiresAt?: number;
      target: { label: string; version: string; amount?: { value: string; currency: string };
        recipient?: { id: string; label: string } };
      answer?: { text: string; at: number };
    } });

export type TaskExecution = {
  activity: {
    title: string; objective?: string; nextAction?: string; state: string; updatedAt: number;
    steps: { id: string; title: string; state?: string }[];
    tickets: { id: string; title: string; state: string; workerId: string;
      question?: string; summary?: string; expiredReview?: string }[];
  };
  acceptance?: {
    files: { id: string; name: string }[]; state: 'held' | 'queued' | 'running'; revision?: number;
    reason?: 'verification' | 'size'; overflow?: { bytes: number; limitBytes: number };
  };
  rounds: WorkCheckRound[];
  events: { id: string; kind: string; at: number; runId?: string; waitMs?: number; state?: string }[];
  calls: { id: string }[]; callsTruncated: boolean; unlinkedCalls?: true;
};

type ScheduleRecord = {
  name: string; active: boolean; revision: number; nextAt?: number; closed?: string;
  timing: { kind: string; time?: string; startAt: string; endAt?: string; timezone?: string;
    intervalSeconds?: number; weekdays?: number[] };
  lastRun?: { state: string; at: number };
  lastResult?: { runId: string; at: number };
};
type Goal = {
  objective: string; progress: string; state: string; revision: number; wakeAt?: string;
  focus?: string; standingUntil?: string; reason?: string;
};

export type TaskData =
  | { kind: 'source' }
  | { kind: 'request' | 'decision'; item: RequestRecord }
  | { kind: 'run'; item: WorkResult }
  | { kind: 'schedule'; item: ScheduleRecord }
  | { kind: 'task'; item: TaskExecution }
  | { kind: 'goal'; item: Goal };

export async function fetchTask(entry: WorkEntry, signal: AbortSignal): Promise<TaskData> {
  const { kind, id, conversationId } = entry;
  // Native permission and planning forms stay in their original context.
  if (kind === 'request' && ['system', 'plan', 'harness', 'harness_question'].includes(entry.state))
    return { kind: 'source' };
  const url = threadPath(conversationId, '/work-detail?' + new URLSearchParams({ kind, id }));
  const load = <T>() => request<T>(url, { signal, cache: 'no-store' });
  switch (kind) {
    case 'decision': case 'request': return { kind, item: await load<RequestRecord>() };
    case 'task': return { kind, item: await load<TaskExecution>() };
    case 'run': return { kind, item: await load<WorkResult>() };
    case 'goal': return { kind, item: await load<Goal>() };
    case 'schedule': return { kind, item: await load<ScheduleRecord>() };
  }
}

export function taskDescriptor(entry: WorkEntry, data: TaskData) {
  const { state, title, at } = entry;
  switch (data.kind) {
    case 'task': return { state: data.item.activity.state, title: data.item.activity.title, at: data.item.activity.updatedAt };
    case 'run': return { state: data.item.state, title: data.item.title || title, at: data.item.startedAt };
    case 'goal': return { state: data.item.state, title: data.item.objective, at };
    case 'schedule': return { state: data.item.closed ?? (data.item.active ? 'scheduled' : 'disabled'), title: data.item.name, at };
    case 'request': case 'decision': {
      const card = data.item;
      if (data.kind === 'decision' && card.kind === 'file')
        return { state: card.review.state, title: card.name, at };
      if (card.kind === 'approval' && card.request.facts?.tool === 'roppo_remote') {
        const { peer, target } = card.request.facts;
        return { state, title: [peer, target].filter(Boolean).join(' · ') || title, at: card.createdAt ?? at };
      }
      const heading = card.kind === 'choice' ? card.decision.question : card.kind === 'file' ? card.name
        : card.kind === 'question' ? card.question.question : card.request.notice || card.request.facts?.path || title;
      return { state, title: heading, at };
    }
    default: return { state, title, at };
  }
}

export type TaskCommand = (path: string, body: unknown, done: string, method?: 'PATCH') => void;
export type ActionProps = { entry: WorkEntry; disabled: boolean; submit: TaskCommand };
