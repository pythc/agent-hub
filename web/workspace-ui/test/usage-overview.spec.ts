import { expect, it } from 'vitest';
import type { UsageDetail } from '../../../src/usage-contract';
import { addDetail, emptyUsage, streakBounds, summarizeActivity } from '../src/live/usage-overview';

const row: UsageDetail = {
  model: 'm', backend: 'fixture', purpose: 'direct', calls: 1,
  total: 6, input: 5, cached: 0, output: 1, unsplit: 0,
};

it('keeps zero, partial and absent measurements distinct across days, models and roles', () => {
  const known: UsageDetail = { ...row, coverage: { total:'complete', input:'complete', output:'complete', cached:'complete' }};
  const missing: UsageDetail = { ...row, input: 0, output: 0, total: null,
    coverage: { total:'missing', input:'missing', output:'missing', cached:'missing' }};
  const totals = addDetail(emptyUsage(), known);
  expect(totals).toMatchObject({ total: 6, calls: 1, cachedTokens: 0, coverage: { cached: 'complete' } });
  expect(addDetail(totals, missing)).toMatchObject({ total: 6, calls: 2, cachedTokens: 0,
    coverage: { total: 'partial', cached: 'partial' } });
  expect(addDetail(totals, known)).toMatchObject({ total: 12, calls: 3, inputTokens: 10,
    coverage: { total: 'partial', cached: 'partial' } });
  expect(known.coverage?.cached).toBe('complete');
});

it('never presents legacy zero segments as explicitly reported', () => {
  const totals = addDetail(emptyUsage(), row);
  expect(totals.coverage).toEqual({ total:'complete', input:'complete', output:'complete', cached:'missing' });
  const next = addDetail(totals, { ...row, input: 0, cached: 5 });
  expect(next.coverage).toMatchObject({ input:'complete', cached:'partial' });
  expect(next.cachedTokens).toBe(5);
  expect(addDetail(emptyUsage(), { ...row, total: 0, input: 0, output: 0 }).coverage).toMatchObject({
    total:'complete', input:'missing', output:'missing', cached:'missing',
  });
});

it('includes unallocated readings in field labels but never in additive chart segments', () => {
  const mix = addDetail(emptyUsage(), {
    ...row, input:10, cached:0, output:10, unsplit:125, total:145, unallocated:{input:100,cached:99,output:0},
    coverage:{total:'complete',cached:'complete',input:'complete',output:'partial'},
  });
  expect(mix.reported).toEqual({input:110,cached:99,output:10});
  expect(mix.cachedTokens + mix.inputTokens + mix.outputTokens + mix.unsplit).toBe(mix.total);
});

it('distinguishes empty days from missing activity and explicit zero in longer windows', () => {
  const empty = { calls: 0, tokens: null };
  const zero = { calls: 1, tokens: 0 };
  const missing = { calls: 2, tokens: null };
  expect(summarizeActivity([empty])).toMatchObject({ calls:0 });
  expect(summarizeActivity([empty, zero])).toEqual({ calls:1, tokens:0, coverage:'complete' });
  expect(summarizeActivity([missing, empty])).toEqual({ calls:2, tokens:0, coverage:'missing' });
  expect(summarizeActivity([missing, zero])).toEqual({ calls:3, tokens:0, coverage:'partial' });
  expect(summarizeActivity([{ calls:2, tokens:10, incompleteCalls:1 },zero])).toEqual({
    calls:3, tokens:10, coverage:'partial',
  });
});

it('does not claim a streak ended on a day with missing usage', () => {
  const active = {calls:1, tokens:8}, unknown = {calls:1, tokens:null}, zero = {calls:1, tokens:0};
  expect(streakBounds([active, unknown])).toEqual({current:0, possible:2, longest:1, possibleLongest:2});
  expect(streakBounds([active, zero])).toEqual({current:0, possible:0, longest:1, possibleLongest:1});
  expect(streakBounds([active, {...zero, incompleteCalls:1}, active])).toEqual({
    current:1, possible:3, longest:1, possibleLongest:3,
  });
});
