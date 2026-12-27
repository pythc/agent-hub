import { expect, it } from 'vitest';
import {
  branchFacts, combineVersions, comparisonQuery, orientChange, startingPair, workspaceChoice,
  type WorkspaceSnapshot,
} from '../src/live/checkpoint-compare';
import type { Snapshot } from '../src/live/contracts';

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

it('copies the whole target by default and sends only the selected changes onto the exact base when checked', () => {
  const pins = { point: latest.point, version: latest.version };
  const files = ['z.md', '[todo].md'];
  expect(workspaceChoice(base, latest, [])).toEqual(pins);
  const selection = workspaceChoice(base, latest, files);
  expect(selection).toEqual({ ...pins, onto: { point: 'base', version: 'a' }, paths: ['[todo].md', 'z.md'] });
  expect(workspaceChoice(base, latest, [...files].reverse())).toEqual(selection);
  expect(files[0]).toBe('z.md');
  const change = { path: 'a', status: 'A' as const };
  expect(orientChange(change, true).status).toBe('D');
  expect(orientChange(orientChange(change, true), true)).toEqual(change);
});

it('encodes version identifiers without interpreting them as query parameters', () => {
  const point = 'm:alert?seen=1&path=secret';
  const url = new URL(comparisonQuery(base, { ...here, point }), 'http://localhost');
  expect(Object.fromEntries(url.searchParams)).toEqual({ from: 'base', fromVersion: 'a', to: point, toVersion: 'c' });
});

const row = (text: string, options: Record<string, unknown> = {}) =>
  ({ id: 'm:' + text, runId: 'current', role: 'assistant', status: 'complete', text, ...options });
const published = [{ id: 'a', name: 'new.md' }, { id: 'b', name: 'new.md' }, { id: 'file', name: 'worker.md' }];

it('uses the last completed public reply, never a private message, file card, decision, or interrupted draft', () => {
  const view = {
    run: { id: 'current', state: 'completed' },
    hasMore: true,
    deliveries: published,
    messages: [
      row('older', { runId: 'previous', deliveries: [{ id: 'old', name: 'old.md' }] }),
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
      row('worker failed', { id: 'worker:failure:1' }),
      row('internal', { handoff: 'files' }),
      row('planning only', { planningOnly: true }),
      row('progress', { commentary: true }),
      row('attachment.md', { id: 'router-retained:one' }),
      row('previous delivery', { id: 'pickup-file:archived' }),
      row('only a receipt', { id: 'direct-file:one' }),
      row('unfinished', { status: 'interrupted' }),
      row('failed', { status: 'failed' }),
      row('not final', { status: 'streaming' }),
    ],
  } as unknown as Snapshot;
  expect(branchFacts(view)).toEqual({
    run: view.run, question: 'request', answer: 'done', files: ['a'], deliveries: ['new.md', 'new.md'], partial: false,
  });
  expect(branchFacts({ ...view, messages: view.messages.slice(2) })).toMatchObject({ partial: true });
  expect(branchFacts({ ...view, messages: [view.messages[0], ...view.messages.slice(4)] })).toMatchObject({
    partial: true, answer: undefined, deliveries: ['new.md'],
  });
  expect(branchFacts({ ...view, run: null })).toBeUndefined();
});

it('counts member edits by file within a ticket and counts only distinct published deliveries', () => {
  const worker = { recipient: { id: 'router' }, handoff: 'files', speaker: { id: 'A', kind: 'worker' } };
  const patch = (id: string, path = 'src/index.ts') => ({ id, path });
  const view = {
    run: { id: 'current', state: 'completed' },
    hasMore: false,
    deliveries: published,
    messages: [
      row('steering', { role: 'user', steeringTurnId: 'next' }),
      row('original request', { role: 'user' }),
      row('public reply'),
      row('worker instructions', { ...worker, ticketId: 'ticket-1',
        fileChanges: [patch('p1'), patch('p2')], deliveries: [{ id: 'file', name: 'ignored.md' }] }),
      row('worker output', { ...worker, ticketId: 'ticket-2',
        fileChanges: [patch('p3'), patch('p4', 'data.json'), patch('ignored', ''), { path: 'no-id' }],
        deliveries: [{ id: 'file' }, { id: 'unpublished', name: 'secret' }] }),
      row('stale', { ...worker, runId: 'earlier', fileChanges: [patch('p5', 'old.md')] }),
      row('in progress', { ...worker, status: 'interrupted', fileChanges: [patch('p6', 'draft.md')] }),
      row('commentary', { commentary: true, fileChanges: [patch('p7', 'note.txt')] }),
    ],
  } as unknown as Snapshot;
  expect(branchFacts(view)).toEqual({
    run: view.run, question: 'original request', answer: 'public reply',
    files: ['src/index.ts', 'src/index.ts', 'data.json'], deliveries: ['worker.md'], partial: false,
  });
});

it('fills a truncated transcript from the matching whole run without inventing missing filenames or reusing a stale result', () => {
  const view = {
    run: { id: 'current', state: 'completed' }, hasMore: true, deliveries: published,
    messages: [row('worker only', { recipient: { id: 'router' }, ticketId: 'ticket',
      fileChanges: [{ id: 'p', path: 'visible.md' }], deliveries: [{ id: 'file' }] })],
  } as unknown as Snapshot;
  const result = {
    runId: 'current', title: 'long request', reply: { id: 'public', text: 'earlier reply', truncated: true },
    changes: { edits: 8, files: 3 },
    documents: [{ id: 'file', name: 'worker.md', size: 1 }, { id: 'b', name: 'new.md', size: 2 }],
  };
  expect(branchFacts(view, { ...result, runId: 'previous' })).toMatchObject({
    partial: true, question: undefined, answer: undefined, deliveries: ['worker.md'], files: ['visible.md'],
  });
  expect(branchFacts(view, result)).toMatchObject({
    partial: false, question: 'long request', answer: 'earlier reply…', deliveries: ['worker.md', 'new.md'],
    fileCount: 3, files: ['visible.md'],
  });
  expect(branchFacts(view, { ...result, title: 'x'.repeat(600) })?.question).toBe('x'.repeat(600));
  expect(branchFacts(view, { ...result, title: 'x'.repeat(600), titleTruncated: true, changes: { edits: 0, files: 0 },
    reply: { id: 'direct-file:unseen', text: 'new.md', truncated: false },
  })).toMatchObject({ shortTitle: true, answer: undefined, files: [] });
});
