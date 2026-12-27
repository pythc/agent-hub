import type { Snapshot } from './contracts';
import type { WorkResult } from '../../../shared/task-center';

type Pin = { point: string; version: string };
export type WorkspaceSnapshot = Pin & { kind: 'initial' | 'reply' | 'manual'; at: number };
export type CheckpointPreview = {
  count: number;
  truncated: boolean;
  files: 'current' | 'shared' | 'none';
  snapshot?: WorkspaceSnapshot;
  comparisons: boolean;
  canSave?: boolean;
  branchCount?: number;
};
export type CheckpointWorkspace = Pin & { onto?: Pin; paths?: string[] };
export interface CheckpointCompareProps {
  conversation: string;
  point: string;
  preview: CheckpointPreview;
  disabled?: boolean;
  onFork: (workspace: CheckpointWorkspace) => Promise<void>;
  onSelectBranch?: (id: string) => void;
  onExpandedChange?: (expanded: boolean) => void;
}
export type WorkspaceBranch = { id: string; title: string; at: number; seed?: string };
export interface VersionPage {
  snapshots: WorkspaceSnapshot[];
  snapshot?: WorkspaceSnapshot | null;
  before?: string;
  canSave: boolean;
  branches: WorkspaceBranch[];
}
export interface Comparison {
  files: Array<{ path: string; status: 'A' | 'D' | 'M' }>;
  total: number;
  matched: number;
  more: boolean;
  omitted: boolean;
  identical: boolean;
}
export const selectionLimit = 100;
export const pageSize = 100;
type FileChange = Comparison['files'][number];

// Reverse a choice without losing it when the two immutable endpoints swap.
export function orientChange(row: FileChange, reverse: boolean): FileChange {
  if (!reverse || row.status === 'M') return row;
  return { path: row.path, status: row.status === 'A' ? 'D' : 'A' };
}

export function combineVersions(current: WorkspaceSnapshot[], next: WorkspaceSnapshot[]) {
  const byPoint = new Map<string, WorkspaceSnapshot>();
  for (const row of [...current, ...next]) {
    if (!byPoint.has(row.point)) byPoint.set(row.point, row);
  }
  return [...byPoint.values()].sort((a, b) => b.at - a.at);
}

export function startingPair(snapshots: WorkspaceSnapshot[], here?: WorkspaceSnapshot) {
  const to = here ?? snapshots[0];
  const others = snapshots.filter(s => s.point !== to.point);
  const from = others.find(s => s.at <= to.at && s.version !== to.version) ?? others[0] ?? to;
  return { from, to };
}

export function comparisonQuery(from: Pin, to: Pin) {
  const query = new URLSearchParams({ from: from.point, fromVersion: from.version, to: to.point, toVersion: to.version });
  return '/checkpoints/comparison?' + query;
}

export function workspaceChoice(from: Pin, to: Pin, paths: string[]): CheckpointWorkspace {
  const pin = ({ point, version }: Pin) => ({ point, version });
  // Keep the command canonical across retries. Local labels and list order
  // cannot be used as version identifiers.
  if (!paths.length) return pin(to);
  return { ...pin(to), onto: pin(from), paths: [...paths].sort() };
}

type TranscriptRow = Snapshot['messages'][number] & {
  handoff?: string; workerPatchReceipt?: true; steeringTurnId?: string; fileReview?: unknown; planningOnly?: true;
};
export type BranchResult = Pick<WorkResult, 'runId' | 'title' | 'documents' | 'reply' | 'changes'>;

const fileReceipt = (id: string) => /^(direct-file|router-file|router-retained|pickup-file|worker-diff):/.test(id);
function isReply(m: TranscriptRow) {
  const text = m.text.trim();
  return !m.recipient && !m.ticketId && !m.handoff && !m.decision && !m.imageShare && !m.fileReview
    && !m.planningOnly && !m.workerPatchReceipt && m.speaker?.kind !== 'worker' && !m.fileChanges?.length
    && !fileReceipt(m.id) && !!text && text !== m.deliveries?.map(file => file.name).join(', ');
}

/** The transcript carries filenames. For turns longer than its page, use the
 * same whole-turn counts, published documents and excerpts as the task center. */
export function branchFacts(view: Snapshot, result?: BranchResult) {
  if (!view.run) return;
  const run = view.run;
  const rows: TranscriptRow[] = view.messages.filter(m => m.runId === run.id);
  const visible = rows.filter(m => !m.opening && !m.commentary && !/^(card-preview|worker:failure):/.test(m.id));
  const question = visible.find(m => m.role === 'user' && !m.recipient && !m.steeringTurnId);
  const completed = visible.filter(m => m.role === 'assistant' && m.status === 'complete');
  const answer = completed.findLast(isReply);
  const published = new Map((view.deliveries ?? []).map(file => [file.id, file.name]));
  const changes = new Map<string, string>();
  const deliveries = new Map<string, string>();
  // Worker handoffs contribute their visible files, never their private text.
  for (const m of completed) {
    for (const ref of m.deliveries ?? []) {
      const name = published.get(ref.id);
      if (name) deliveries.set(ref.id, name);
    }
    for (const file of m.fileChanges ?? []) {
      if (file.id && file.path) changes.set(JSON.stringify([m.ticketId ?? m.speaker?.id ?? 'direct', file.path]), file.path);
    }
  }
  const whole = result?.runId === run.id ? result : undefined;
  const earlierReply = whole?.reply;
  const excerpt = earlierReply && !fileReceipt(earlierReply.id) && !rows.some(m => m.id === earlierReply.id)
    ? earlierReply.text + (earlierReply.truncated ? '…' : '') : undefined;
  const shortTitle = !question && whole?.title.length === 600;
  const total = whole?.changes.files ?? changes.size;
  const files = changes.size > total ? [] : [...changes.values()];
  return {
    run,
    question: question?.text ?? (shortTitle ? whole?.title + '…' : whole?.title),
    ...(shortTitle && { shortTitle: true }),
    answer: answer?.text ?? excerpt,
    files,
    ...(total > files.length && { fileCount: total }),
    deliveries: whole ? whole.documents.map(file => file.name) : [...deliveries.values()],
    partial: !whole && view.hasMore && (!question || rows[0] === view.messages[0]),
  };
}
