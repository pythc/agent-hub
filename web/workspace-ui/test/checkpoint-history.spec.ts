import { afterEach, expect, it, vi } from 'vitest';
import type { CheckpointRecord } from '../src/data/harness';
import type { Checkpoints, Snapshot } from '../src/live/contracts';
import { WorkspaceRequestError } from '../src/live/api';
import { checkpointText } from '../src/live/checkpoints-text';
import {
  checkpointBranchTitle, checkpointDuration, checkpointError, checkpointRevision, checkpointSender, olderCheckpoints, toolStatus,
} from '../src/live/checkpoint-history';
import { checkpoints } from '../src/live/projection';

afterEach(() => vi.unstubAllGlobals());

it('prepends older records and their branches, retaining server order even with equal timestamps', () => {
  const page = (start: number, stop: number, cursor: number): Checkpoints => ({
    records: Array.from({ length: stop - start + 1 }, (_, i) => ({
      id: 'm:' + (start + i), kind: 'user', text: 'p' + (start + i), at: 100,
    })),
    before: cursor ? 'm:' + cursor : undefined,
    branches: [],
  });
  const old = page(1, 17, 0), middle = page(17, 76, 17), recent = page(77, 136, 77);
  middle.branches.push({ id: 'fork-a', title: 'First', parent: 'm:17', at: 101 });
  recent.branches.push({ id: 'fork-b', title: 'Second', parent: 'm:136', at: 102 });
  const loaded = olderCheckpoints(olderCheckpoints(recent, middle), old);
  expect(loaded.before).toBeUndefined();
  const records = checkpoints(loaded);
  expect(records.map(p => p.label)).toEqual(Array.from({ length: 136 }, (_, i) => 'p' + (i + 1)));
  expect(records[16].branches?.[0]?.threadId).toBe('fork-a');
  expect(records.at(-1)?.branches?.[0]?.threadId).toBe('fork-b');
  expect(() => olderCheckpoints(recent, recent)).toThrow('Repeated checkpoint cursor');
});

it('keeps a sibling number visible when the shared branch name is truncated', () => {
  const title = 'A long conversation '.repeat(3).trim();
  expect(checkpointBranchTitle('↳ ' + title)).toEqual({ title, suffix: undefined });
  expect(checkpointBranchTitle('↳ ' + title + ' (12)')).toEqual({ title, suffix: '(12)' });
  expect(checkpointBranchTitle('Named conversation (12)').title).toBe('Named conversation (12)');
});

it('keeps explicit permission and interruption states distinct and does not invent missing duration', () => {
  const base = { id: 't:read', kind: 'tool', at: 1, label: 'read', text: 'read' } as const;
  const point: CheckpointRecord = { ...base, tool: { name: 'direct_read', state: 'failed' } };
  expect(toolStatus(point)).toBe('失败');
  expect(toolStatus({ ...base, tool: { name: 'x', state: 'failed', permission: 'uncertain' } })).toBe('结果未知');
  expect(toolStatus({ ...base, tool: { name: 'x', state: 'failed', permission: 'denied' } })).toBe('未获批准');
  expect(toolStatus({ ...base, tool: { name: 'x', state: 'interrupted' } })).toBe('已中断');
  expect(checkpointDuration(31)).toBe('31 ms');
  expect(checkpointDuration(12000)).toBe('12 s');
  expect(checkpointDuration(61000)).toBe('1 min 1 s');
  expect(checkpointDuration(0)).toBe('0 ms');
  expect(checkpointDuration(undefined)).toBe('');
});

it('advances a visible history when another tool settles within the same running turn', () => {
  const call = { runId: 'r', kind: 'tool', id: 'a', name: 'direct_read', startedAt: 0, state: 'running' };
  const view = { run: { id: 'r', state: 'running' }, messages: [], calls: [call] } as unknown as Snapshot;
  const revision = checkpointRevision(view);
  view.calls[0] = { ...view.calls[0], endedAt: 15, state: 'completed' };
  expect(checkpointRevision(view)).not.toBe(revision);
});

it('shows a mixed native batch as partial when some calls failed or were skipped', () => {
  const batch = { id: 't:b', kind: 'tool', at: 1, text: 'web', tool: { name: 'opencode/webfetch_batch', state: 'completed' } } as const;
  for (const [failed, skipped] of [[1, 0], [0, 1], [1, 1]]) {
    const [record] = checkpoints({ records: [{ ...batch, nativeBatch: { completed: 1, failed, skipped } }], branches: [] });
    expect(toolStatus(record)).toBe('部分完成');
    expect(toolStatus({ ...record, tool: { ...batch.tool, permission: 'uncertain' } })).toBe('结果未知');
  }
  expect(toolStatus({ ...batch, label: 'web', nativeBatch: { completed: 2, failed: 0, skipped: 0 } })).toBe('成功');
  expect(toolStatus({ ...batch, label: 'web', tool: { ...batch.tool, state: 'failed' },
    nativeBatch: { completed: 0, failed: 1, skipped: 1 } })).toBe('失败');
});

it('refreshes checkpoint file metadata when a draft is published in place', () => {
  const view = { calls: [], messages: [{ id: 'draft' }], deliveries: [] } as unknown as Snapshot;
  const before = checkpointRevision(view);
  view.deliveries.push({ id: 'file', name: 'draft.md', size: 19 });
  expect(checkpointRevision(view)).not.toBe(before);
});

it('describes snapshot failures without exposing host diagnostics or promising a retry of a rejected write', () => {
  for (const [code, status, expected] of [
    ['snapshot_conflict', 409, '完整快照'], ['snapshot_changed', 409, '重新选择'],
    ['snapshot_unavailable', 404, '重新选择'], ['snapshot_busy', 409, '终端'],
    ['snapshot_failed', 500, '保存快照'], ['checkpoint_unavailable', 404, '不可访问'],
    ['unrecognized', 403, '无权'], ['other', 500, '未确认'],
  ] as const) {
    const displayed = checkpointError(new WorkspaceRequestError(status, code, '/private/path'), 'fork');
    expect(displayed).toContain(expected);
    expect(displayed).not.toContain('/private/');
    expect(checkpointText[displayed]).toBeTruthy();
  }
});

it('keeps lost snapshot forks idempotent across reordered file selections but separates different destination versions', async () => {
  const operations: string[] = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    operations.push(JSON.parse(init.body as string).operationId);
    if (operations.length === 1) return new Response('{}', { status: 503 });
    return new Response(JSON.stringify({ id: 'child' }));
  });
  const send = checkpointSender();
  const workspace = { point: 'p', version: 'a', onto: { point: 'q', version: 'b' }, paths: ['x', 'y'] };
  await expect(send('c', 'p', workspace)).rejects.toMatchObject({ status: 503 });
  await send('c', 'p', { ...workspace, onto: { point: 'q', version: 'd' } });
  await send('c', 'p', { ...workspace, paths: ['y', 'x'] });
  expect(operations[0]).not.toBe(operations[1]);
  expect(operations[0]).toBe(operations[2]);
});

it('coalesces double submits, retries uncertain requests with the same ID, and permits intentional siblings', async () => {
  const requests: Array<{point: string; operationId: string}> = [];
  const fetcher = vi.fn(async (_path: string, init: RequestInit) => {
    requests.push(JSON.parse(init.body as string));
    if (requests.length === 1) throw new TypeError('network lost');
    return new Response(JSON.stringify({ id: 'child' }));
  });
  vi.stubGlobal('fetch', fetcher);
  const send = checkpointSender();
  const first = send('c', 't:read');
  expect(send('c', 't:read')).toBe(first);
  await expect(first).rejects.toThrow('network lost');
  await send('c', 't:read', { point: 't:read', version: 'snapshot' });
  await send('c', 't:read');
  await send('c', 't:read');
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(requests[0].operationId).toBe(requests[2].operationId);
  expect(new Set(requests.map(r => r.operationId)).size).toBe(3);
});
