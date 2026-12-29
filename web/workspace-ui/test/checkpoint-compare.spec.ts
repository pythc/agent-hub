import { expect, it } from 'vitest';
import {
  acceptanceText, branchCost, branchState, combineVersions, comparisonQuery, orientChange, startingPair, workspaceChoice,
  type WorkspaceSnapshot,
} from '../src/live/checkpoint-compare';
import type { BranchTurn } from '../../shared/branch-outcome';
import { changeCounts, fullCopyReason, type WorkspaceChange } from '../../shared/workspace-changes';
import { isResultReply } from '../../shared/task-center';

const base: WorkspaceSnapshot = { point: 'base', version: 'a', kind: 'initial', at: 0 };
const saved: WorkspaceSnapshot = { point: 's:id', version: 'b', kind: 'manual', at: 10 };
const here: WorkspaceSnapshot = { point: 'm:reply', version: 'c', kind: 'reply', at: 20 };
const latest: WorkspaceSnapshot = { point: 's:new', version: 'd', kind: 'manual', at: 30 };

it('keeps the exact reply selected when newer versions exist and de-duplicates older pages by point', () => {
  const all = combineVersions([latest, base, here], [here, saved]);
  expect(all).toEqual([latest, here, saved, base]);
  expect(startingPair(all, here)).toEqual({ from: saved, to: here });
  expect(startingPair(all)).toEqual({ from: here, to: latest });
  expect(startingPair([base])).toEqual({ from: base, to: base });
  expect(startingPair([{ ...latest, version: 'c' }, here, base])).toEqual({
    from: base, to: { ...latest, version: 'c' },
  });
});

it('copies the whole target only in full mode and sends only the selected changes onto the exact base', () => {
  const pins = { point: latest.point, version: latest.version };
  const files: WorkspaceChange[] = [{ path: 'z.md', status: 'M' }, { path: '[todo].md', status: 'A' }];
  expect(workspaceChoice(base, latest)).toEqual(pins);
  expect(workspaceChoice(base, latest, [])).toBeUndefined();
  expect(workspaceChoice(base, latest, Array.from({ length: 101 }, (_, i) => ({ path: String(i), status: 'D' })))).toBeUndefined();
  const selection = workspaceChoice(base, latest, files);
  expect(selection).toEqual({ ...pins, onto: { point: 'base', version: 'a' }, paths: ['[todo].md', 'z.md'] });
  expect(workspaceChoice(base, latest, [...files].reverse())).toEqual(selection);
  expect(files[0].path).toBe('z.md');
  const change = { path: 'a', status: 'A' as const };
  expect(orientChange(change, true).status).toBe('D');
  expect(orientChange(orientChange(change, true), true)).toEqual(change);
});

it('reverses impact and restrictions without silently losing unsupported selections', () => {
  const rows: WorkspaceChange[] = [
    { path: 'parent/child', status: 'D', needsDirectory: true },
    { path: 'planned', status: 'A', intentToAdd: true },
    { path: 'changed', status: 'M' },
    { path: 'added', status: 'A' },
  ];
  expect(changeCounts(rows)).toEqual({ A: 2, M: 1, D: 1 });
  expect(workspaceChoice(base, latest, rows)?.paths).toEqual(['added', 'changed', 'parent/child', 'planned']);
  const reversed = rows.map(row => orientChange(row, true));
  expect(changeCounts(reversed)).toEqual({ A: 1, M: 1, D: 2 });
  expect(reversed.map(fullCopyReason)).toEqual(['directory', 'intent', undefined, undefined]);
  expect(workspaceChoice(latest, base, reversed)).toBeUndefined();
  expect(workspaceChoice(latest, base, reversed.slice(2))?.paths).toEqual(['added', 'changed']);
  expect(reversed.map(row => orientChange(row, true))).toEqual(rows);
});

it('encodes version identifiers without interpreting them as query parameters', () => {
  const point = 'm:alert?seen=1&path=secret';
  const url = new URL(comparisonQuery(base, { ...here, point }), 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({ from: 'base', fromVersion: 'a', to: point, toVersion: 'c' });
});

const row = (text: string, options: Record<string, unknown> = {}) =>
  ({ id: 'm:' + text, runId: 'current', role: 'assistant', status: 'complete', text, ...options });

it('uses the last completed public reply, never a private message, file card, decision, or interrupted draft', () => {
  const rows = [
    row('request', { role: 'user' }),
    row('work', { fileChanges: [{ id: '1', path: 'a' }, { id: '2', path: 'a' }] }),
    row('done', { deliveries: [{ id: 'a', name: 'new.md' }, { id: 'b', name: 'new.md' }] }),
    row('unrelated', { recipient: { id: 'another' } }),
    row('private', { speaker: { id: 'worker', kind: 'worker' } }),
    row('new.md', { deliveries: [{ id: 'b', name: 'new.md' }] }),
    row('pending.md', { id: 'router-file:pending' }),
    row('file label', { fileReview: { state: 'pending' } }),
    row('image caption', { imageShare: 'image' }),
    row('confirm?', { decision: { question: 'confirm?' } }),
    row('internal', { handoff: 'files' }),
    row('planning only', { planningOnly: true }),
    row('progress', { commentary: true }),
    row('attachment.md', { id: 'router-retained:one' }),
    row('previous delivery', { id: 'pickup-file:archived' }),
    row('only a receipt', { id: 'direct-file:one' }),
    row('unfinished', { status: 'interrupted' }),
    row('failed', { status: 'failed' }),
    row('not final', { status: 'streaming' }),
  ];
  expect(rows.filter(isResultReply)).toEqual([rows[2]]);
});

const turn: BranchTurn = {
  id: 'one', question: 'test', deliveries: [], files: [], fileCount: 0, state: 'completed', uncertain: false,
  metrics: {
    models: ['a'], elapsedMs: 200, partial: false, truncated: false,
    tools: { count: 1, running: 0, pending: 0, mixed: 0, denied: 0, unknown: 0, cancelled: 0, failed: 0, activeMs: 50, parallelMs: 0 },
    usage: { inputTokens: 700, cachedInputTokens: 10, outputTokens: 100, totalTokens: 800, partial: false },
  },
};

it('keeps unresolved operations and background work separate from closed turns and estimates', () => {
  const rates = { input: 2, output: 4 };
  expect(branchCost(turn, rates)).toBeCloseTo(.0018, 6);
  for (const row of [{ ...turn, uncertain: true }, { ...turn, background: 1 }]) {
    expect(branchState(row)).toBe(row.uncertain ? 'uncertain' : 'background');
    expect(branchCost(row, rates)).toBeNull();
  }
  for (const state of ['uncertain', 'held', 'rebuilding', 'recorded', 'running', 'waiting', 'queued']) {
    expect(branchState({ ...turn, state })).toBe(state);
    expect(branchCost({ ...turn, state }, rates)).toBeNull();
  }
  expect(branchCost({ ...turn, metrics: { ...turn.metrics, truncated: true } }, rates)).toBeNull();
});

it('summarizes recorded final checks only, without treating missing evidence as a pass', () => {
  const t = (text: string) => text;
  expect(acceptanceText(t)).toBe('未记录');
  expect(acceptanceText(t, { passed: 0, failed: 0, other: 0 })).toBe('未记录');
  expect(acceptanceText(t, { passed: 2, failed: 0, other: 0 })).toBe('通过 2');
  expect(acceptanceText(t, { passed: 0, failed: 1, other: 3 })).toBe('未通过 1 · 证据不足 3');
  expect(acceptanceText(t, { passed: 3, failed: 2, other: 1 })).toBe('通过 3 · 未通过 2 · 证据不足 1');
});
