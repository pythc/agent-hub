import type { BranchTurn } from '../../../shared/branch-outcome';
import { fullCopyReason, type changeCounts, type WorkspaceChange } from '../../../shared/workspace-changes';
import { estimatedCost, type UnitRates } from './usage-price';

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
export type FileChoice = { selective: boolean; setSelective: (value: boolean) => void };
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
  files: WorkspaceChange[];
  counts: ReturnType<typeof changeCounts>;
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
  return { ...row, status: row.status === 'A' ? 'D' : 'A' };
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

export function workspaceChoice(from: Pin, to: Pin, selected?: readonly FileChange[]): CheckpointWorkspace | undefined {
  const pin = ({ point, version }: Pin) => ({ point, version });
  // An empty selection, including one cleared by changing versions, must
  // never expand to the complete target snapshot.
  if (!selected) return pin(to);
  if (!selected.length || selected.length > selectionLimit || selected.some(fullCopyReason)) return;
  // Keep the command canonical across retries. Local labels and list order
  // cannot be used as version identifiers.
  return { ...pin(to), onto: pin(from), paths: selected.map(file => file.path).sort() };
}

export function branchState(turn: Pick<BranchTurn, 'uncertain' | 'state' | 'background'>) {
  if (turn.uncertain) return 'uncertain';
  return turn.background && turn.state === 'completed' ? 'background' : turn.state;
}

export function branchCost(turn?: BranchTurn, rates?: UnitRates) {
  if (!turn || !rates || turn.background || !['completed', 'cancelled', 'failed'].includes(branchState(turn))) return null;
  const { truncated, usage } = turn.metrics;
  return truncated || usage.totalTokens === null ? null : estimatedCost(usage, rates);
}

export function acceptanceText(t: (text: string) => string, checks?: BranchTurn['metrics']['acceptance']) {
  if (!checks) return t('未记录');
  return (['passed', 'failed', 'other'] as const).flatMap(key => checks[key] > 0
    ? [t({ passed: '通过 {n}', failed: '未通过 {n}', other: '证据不足 {n}' }[key]).replace('{n}', String(checks[key]))]
    : []).join(' · ') || t('未记录');
}
