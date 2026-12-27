import { mergeUsageReadings, type UsageCoverage, type UsageDetail, type UsageReadings } from '../../../../src/usage-contract';

export interface UsageTotals {
  calls: number;
  total: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  unsplit: number;
  coverage?: UsageReadings;
  reported: {input: number; cached: number; output: number};
}

export const emptyUsage = (): UsageTotals => ({
  reported: {input: 0, cached: 0, output: 0},
  calls: 0, total: 0, inputTokens: 0, outputTokens: 0, cachedTokens: 0, unsplit: 0,
});

export function addDetail(target: UsageTotals, row: UsageDetail) {
  target.calls += row.calls;
  target.total += row.total ?? 0;
  target.inputTokens += row.input;
  target.outputTokens += row.output;
  target.cachedTokens += row.cached;
  target.unsplit += row.unsplit;
  target.reported.input += row.input + row.cached + (row.unallocated?.input ?? 0);
  target.reported.output += row.output + (row.unallocated?.output ?? 0);
  target.reported.cached += row.cached + (row.unallocated?.cached ?? 0);
  // Legacy hosts preserved null totals, but collapsed missing components to
  // zero. Show their positive readings and never infer an explicit zero.
  target.coverage = mergeUsageReadings(target.coverage, row.coverage ?? {
    total: row.total === null ? 'missing' : 'complete',
    input: row.input + row.cached > 0 ? 'complete' : 'missing',
    output: row.output > 0 ? 'complete' : 'missing',
    cached: row.cached > 0 ? 'complete' : 'missing',
  });
  return target;
}

type Activity = { calls: number; tokens: number | null; incompleteCalls?: number };

export function summarizeActivity(days: Activity[]) {
  let tokens = 0;
  let calls = 0;
  let missing = false;
  let reported = false;
  for (const day of days) {
    if (!day.calls) continue;
    calls += day.calls;
    tokens += day.tokens ?? 0;
    if (day.tokens !== null) reported = true;
    if (day.tokens === null || day.incompleteCalls) missing = true;
  }
  const coverage: UsageCoverage = !reported ? 'missing' : missing ? 'partial' : 'complete';
  return { tokens, calls, coverage };
}

// A day with calls but no usable total may extend a streak. Only report
// an exact day count if the missing readings could not change the answer.
export function streakBounds(days: Activity[]) {
  let current = 0, longest = 0, possible = 0, possibleLongest = 0;
  for (const day of days) {
    const measured = (day.tokens ?? 0) > 0;
    const uncertain = day.calls > 0 && (day.tokens === null || !!day.incompleteCalls);
    current = measured ? current + 1 : 0;
    possible = measured || uncertain ? possible + 1 : 0;
    longest = Math.max(longest, current);
    possibleLongest = Math.max(possibleLongest, possible);
  }
  return { current, possible, longest, possibleLongest };
}
