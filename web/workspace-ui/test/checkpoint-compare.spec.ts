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

it('compares only evidence from the latest run, excluding private messages, partial replies, and earlier deliveries', () => {
  const row = (text: string, options: Record<string, unknown> = {}) =>
    ({ runId: 'current', role: 'assistant', text, ...options });
  const view = {
    run: { id: 'current', state: 'completed' },
    hasMore: true,
    messages: [
      row('older', { runId: 'previous', deliveries: [{ id: 'old', name: 'old.md' }] }),
      row('request', { role: 'user' }),
      row('work', { commentary: true, fileChanges: [{ path: 'a' }, { path: 'a' }] }),
      row('done', { deliveries: [{ id: 'a', name: 'new.md' }, { id: 'b', name: 'new.md' }] }),
      row('unrelated', { recipient: { id: 'another' } }),
      row('new.md', { deliveries: [{ id: 'b', name: 'new.md' }] }),
      row('pending.md', { id: 'router-file:pending' }),
      row('unfinished', { status: 'interrupted' }),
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
