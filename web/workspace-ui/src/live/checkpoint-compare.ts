import type { Snapshot } from './contracts';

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

export function branchFacts(view: Snapshot) {
  if (!view.run) return;
  const run = view.run;
  const rows = view.messages.filter(m => m.runId === run.id && !m.recipient && !m.opening);
  const question = rows.find(m => m.role === 'user');
  // Deliveries can be emitted after a reply, or survive an interrupted turn.
  // The synthetic filename in such a receipt isn't an answer.
  const answer = rows.findLast(m => m.role === 'assistant' && !m.commentary && !m.ticketId
    && (!m.status || m.status === 'complete') && !m.fileChanges?.length && !m.id?.startsWith('router-file:')
    && m.text.trim() && m.text !== m.deliveries?.map(file => file.name).join(', '));
  const changes = new Set(rows.flatMap(m => m.fileChanges?.map(file => file.path) ?? []));
  const deliveries = new Map(rows.flatMap(m => m.deliveries?.map(file => [file.id, file.name] as const) ?? []));
  return {
    run,
    question: question?.text,
    answer: answer?.text,
    files: [...changes],
    deliveries: [...deliveries.values()],
    partial: view.hasMore && (!question || rows[0] === view.messages[0]),
  };
}
