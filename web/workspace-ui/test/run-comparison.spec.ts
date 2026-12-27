import { expect, it } from 'vitest';
import { breakdown, byScope, distribution, repeatedInputs, summarize, type Row } from '../src/live/run-comparison';

const base: Row = {
  runId: 'turn', conversationId: 'chat', at: 0, title: 'Question', conversation: 'Research',
  origin: 'initial', mode: 'direct', state: 'complete', version: '0.11.0',
  models: ['model-A'], modelsIncomplete: false, elapsedMs: 12000, truncated: false,
  tools: [{ name: 'direct_read', count: 3, measured: 3, failed: 1, activeMs: 3000 }],
  toolCount: 3, failedTools: 1, approvals: 1, waitingMs: 3200, retries: 2, deliveries: 3,
  reviews: { approved: 1, denied: 0, pending: 1 },
  tokens: { inputTokens: 100, cachedInputTokens: 50, outputTokens: 10, totalTokens: 110, partial: false },
  question: 'question1', conditions: 'key1',
};

it('uses opaque exact inputs, keeping similar titles and new contexts distinct', () => {
  const rows = [base, { ...base, models: ['other'] }, { ...base, conditions: 'key2', question: 'question2' }];
  expect(repeatedInputs(rows)).toMatchObject([{ strict: true, key: 'key1', count: 2 }]);
  const mixed = [...rows, { ...base, conditions: undefined }];
  expect(repeatedInputs(mixed)).toMatchObject([
    { strict: true, key: 'key1', count: 2 }, { strict: false, key: 'question1', count: 3 },
  ]);
  expect(byScope(mixed, 'question1', 'resEarch')).toHaveLength(3);
  expect(byScope(mixed, 'key1', 'othER')).toHaveLength(1);
  expect(byScope(mixed, 'mixed', 'direct_read')).toHaveLength(4);
  expect(byScope(mixed, 'gone', '')).toHaveLength(0);
});

it('computes medians and nearest-rank p90 over known time spans, preserving real zeros', () => {
  expect(distribution([110, 70, 40, 0, Infinity, NaN, -1, null])).toEqual({ count: 4, median: 55, p90: 110 });
  expect(distribution(Array.from({ length: 10 }, (_, i) => i + 1))).toEqual({ count: 10, median: 5.5, p90: 9 });
  expect(distribution([null])).toEqual({ count: 0, median: null, p90: null });
});

it('keeps submitted, cancelled, failed, timed, priced, approved and retry populations independent', () => {
  const group = summarize([
    base, { ...base, state: 'failed', elapsedMs: 2000, retries: null, tokens: { ...base.tokens, partial: true } },
    { ...base, state: 'working', elapsedMs: 1 }, { ...base, state: 'unknown', elapsedMs: 2 },
    { ...base, state: 'cancelled', elapsedMs: null, waitingMs: null, retries: 0 },
  ], { input: 10, output: 20, cached: 2 });
  expect(group).toMatchObject({
    count: 5, closed: 3, completed: 1, cancelled: 1, failed: 1, unknown: 1,
    length: { count: 2, median: 7000, p90: 12000 }, deliveries: 15, approved: 5, pending: 5,
    toolCount: 15, failedTools: 5, retryCount: 2, retriesKnown: 2, retried: 1, afterRetry: 1,
    tokens: { count: 2, median: 110 }, costs: { count: 2, median: .0008 },
    waiting: { count: 2, median: 3200 },
  });
});

it('never attributes a mixed or partial model set to an individual model', () => {
  const rows = [base, { ...base, modelsIncomplete: true }, { ...base, models: ['model-A', 'model-B'] },
    { ...base, models: ['model-A + model-B'] }, { ...base, models: [] }];
  const groups = breakdown(rows, 'model');
  expect(new Set(groups.map(g => g.key)).size).toBe(4);
  expect(groups.at(-1)).toMatchObject({ name: undefined, items: [rows[1], rows[4]] });
  expect(breakdown(rows, 'version')).toHaveLength(1);
  expect(breakdown(rows, 'date')).toHaveLength(1);
});

it('uses one measured interval union per run, independently of overlapping tool calls', () => {
  const samples = [base, { ...base, truncated: true }, { ...base, state: 'waiting' as const },
    { ...base, tools: [{ ...base.tools[0], measured: 1 }] }];
  const group = breakdown(samples, 'tool')[0];
  expect(group.items).toHaveLength(4);
  expect(summarize(group.items, undefined, group.name)).toMatchObject({
    toolCount: 12, failedTools: 4, length: { median: 3000, count: 1, p90: 3000 },
  });
});
