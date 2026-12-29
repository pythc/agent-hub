import { command, threadPath, WorkspaceRequestError } from './api';
import { outcome } from './call-summary';
import { uncertainDelivery } from './message-attempt';
import type { CheckpointRecord } from '../data/harness';
import type { Checkpoints, Conversation, Snapshot } from './contracts';
import type { CheckpointWorkspace } from './checkpoint-compare';

export type ForkFromCheckpoint = (point: string, files: CheckpointWorkspace | undefined, observer: AbortSignal) => Promise<void>;

// Keep the same operation after a lost response. Deliberately asking again after
// a successful fork creates a sibling. The host deduplicates by operation ID.
export function checkpointSender() {
  const attempts = new Map<string, { id: string; pending?: Promise<Conversation> }>();
  return (conversation: string, point: string, workspace?: CheckpointWorkspace) => {
    // File selection is a set. Re-selecting the same paths in a different
    // order must still identify the same unacknowledged server operation.
    const key = JSON.stringify([conversation, point, workspace?.point, workspace?.version,
      workspace?.onto?.point, workspace?.onto?.version, [...(workspace?.paths ?? [])].sort()]);
    const attempt = attempts.get(key) ?? { id: crypto.randomUUID() };
    if (attempt.pending) return attempt.pending;
    attempts.set(key, attempt);
    attempt.pending = command<Conversation>(threadPath(conversation, '/checkpoints'), {
      point, operationId: attempt.id, workspace,
    }).then(row => {
      attempts.delete(key);
      return row;
    }, error => {
      if (uncertainDelivery(error)) attempt.pending = undefined;
      else attempts.delete(key);
      throw error;
    });
    return attempt.pending;
  };
}

export function olderCheckpoints(current: Checkpoints, earlier: Checkpoints): Checkpoints {
  // The server's row order is authoritative even when many timestamps tie.
  if (earlier.before && earlier.before === current.before) throw Error('Repeated checkpoint cursor');
  const seen = new Set(current.records.map(point => point.id));
  const branches = new Set(current.branches.map(branch => branch.id));
  return {
    records: [...earlier.records.filter(point => !seen.has(point.id)), ...current.records],
    branches: [...earlier.branches.filter(branch => !branches.has(branch.id)), ...current.branches],
    before: earlier.before,
  };
}

// Siblings generated from the same long text differ only at the end. Keep
// that number outside the ellipsis while leaving custom names intact.
export function checkpointBranchTitle(value: string) {
  const generated = /^↳\s+(.+?)(?:\s+(\(\d+\)))?$/u.exec(value);
  return { title: generated?.[1] ?? value, suffix: generated?.[2] };
}

export function checkpointRevision(view?: Snapshot) {
  if (!view) return '';
  const message = view.messages.findLast(row => !row.commentary && !row.opening && row.status !== 'streaming');
  const tools = view.calls.filter(row => row.kind === 'tool' && row.endedAt != null);
  // Publishing a reviewed draft updates the same message and may leave the run unchanged.
  return [view.run?.id, view.run?.state, message?.id, tools.length, tools.at(-1)?.id, view.deliveries?.length].join('|');
}

export function toolStatus(point: CheckpointRecord) {
  const { tool } = point;
  if (!tool) return undefined;
  switch (outcome({ id: point.id, state: tool.state, permission: tool.permission, nativeBatch: point.nativeBatch })) {
    case 'cancelled': return '已取消';
    case 'denied': return '未获批准';
    case 'uncertain': return '结果未知';
    case 'pending': return '等待审批';
    case 'partial': return '部分完成';
    case 'completed': return '成功';
    case 'failed': return '失败';
    case 'interrupted': return '已中断';
    case 'running': return '执行中';
    default: return '结果未知';
  }
}

export function checkpointDuration(milliseconds?: number) {
  if (milliseconds == null || !Number.isFinite(milliseconds) || milliseconds < 0) return '';
  if (milliseconds < 1000) return (milliseconds > 0 && milliseconds < 1 ? '<1' : Math.round(milliseconds)) + ' ms';
  if (milliseconds < 60_000) return +(milliseconds / 1000).toFixed(2) + ' s';
  return Math.floor(milliseconds / 60_000) + ' min ' + Math.floor((milliseconds % 60_000) / 1000) + ' s';
}

export function checkpointError(error: unknown, action: 'fork' | 'read' = 'read') {
  if (error instanceof WorkspaceRequestError) {
    if (error.code === 'snapshot_conflict') return '无法安全合并所选文件，请改用完整快照。';
    if (error.code === 'snapshot_unavailable' || error.code === 'snapshot_changed') return '快照已失效，请刷新后重新选择。';
    if (error.code === 'snapshot_busy') return '请等待当前任务完成，并在终端中点击“结束终端”后重试。收起面板会保留会话。';
    if (error.code === 'snapshot_failed') return '未能保存快照，请稍后重试。';
    if (error.code === 'checkpoint_conflict') return '操作与当前检查点不一致，请刷新后重试。';
    if (error.code === 'project_source_unavailable') return '项目来源不可用，请检查授权。';
    if (error.status === 403) return '当前账号无权查看此记录。';
    if (error.status === 404) return '记录已失效或不可访问。';
  }
  if (action === 'fork') return uncertainDelivery(error)
    ? '还未确认创建结果。用相同选项重试可核对原请求。' : '未能创建分支，请刷新后重试。';
  return '无法载入记录，请重试。';
}
