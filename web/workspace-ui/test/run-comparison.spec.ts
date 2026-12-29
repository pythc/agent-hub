import { expect, it } from 'vitest';
import { breakdown, byScope, comparisonSince, distribution, matchesResult, repeatedInputs, summarize, type Row } from '../src/live/run-comparison';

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

it('includes today and starts at local midnight across month, year and daylight-saving boundaries', () => {
  expect(comparisonSince(0)).toBeUndefined();
  expect(comparisonSince(7, new Date(2026, 11, 27, 12).getTime())).toBe(new Date(2026, 11, 21).getTime());
  expect(comparisonSince(7, new Date(2027, 0, 1).getTime())).toBe(new Date(2026, 11, 26).getTime());
  expect(comparisonSince(7, new Date(2026, 2, 10, 15).getTime())).toBe(new Date(2026, 2, 4).getTime());
  expect(comparisonSince(30, new Date(2026, 10, 2, 23, 59).getTime())).toBe(new Date(2026, 9, 4).getTime());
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

it('filters mixed batches and unknowns without counting denials or cancellations as tool failures', () => {
  const row: Row = { ...base, toolCount: 5, mixedTools: 1, unknownTools: 1, deniedTools: 1, cancelledTools: 1,
    tools: [
      { name: 'fetch_batch', count: 1, failed: 0, mixed: 1, measured: 1, activeMs: 10 },
      { name: 'read', count: 4, failed: 1, unknown: 1, cancelled: 1, denied: 1, measured: 2, activeMs: 20 },
    ] };
  expect(matchesResult(row, 'attention', 'fetch_batch')).toBe(true);
  expect(matchesResult(row, 'mixed', 'fetch_batch')).toBe(true);
  expect(matchesResult(row, 'mixed', 'read')).toBe(false);
  for (const key of ['unknown','cancelled','denied','failed'] as const) {
    expect(matchesResult(row, key)).toBe(true);
    expect(matchesResult(row, key, 'read')).toBe(true);
    expect(matchesResult(row, key, 'fetch_batch')).toBe(false);
  }
  expect(summarize([row], undefined, 'fetch_batch')).toMatchObject({
    toolCount: 1, mixedTools: 1, unknownTools: 0, failedTools: 0, cancelledTools: 0, deniedTools: 0,
  });
  expect(summarize([row])).toMatchObject({
    toolCount: 5, mixedTools: 1, unknownTools: 1, failedTools: 1, cancelledTools: 1, deniedTools: 1,
  });
});

it('keeps final verdicts per goal separate from counts of reviewed runs and approved files', () => {
  const plain = { ...base, toolCount: 0, failedTools: 0, tools: [] };
  const accepted = { ...plain, acceptance: { passed: 2, failed: 0, other: 0 } };
  const rejected = { ...plain, acceptance: { passed: 0, failed: 1, other: 1 } };
  expect(summarize([plain, accepted, rejected])).toMatchObject({
    count: 3, approved: 3, reviewedRuns: 2, accepted: 2, rejected: 1, insufficient: 1,
  });
  expect(matchesResult(plain, 'noVerdict')).toBe(true);
  expect(matchesResult(plain, 'attention')).toBe(false);
  expect(matchesResult(accepted, 'noVerdict')).toBe(false);
  expect(matchesResult(accepted, 'attention')).toBe(false);
  expect(matchesResult(rejected, 'attention')).toBe(true);
  expect(matchesResult(rejected, 'unaccepted')).toBe(true);
  expect(matchesResult(rejected, 'failed')).toBe(false);
});
