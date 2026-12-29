import type { ComparisonRow } from '../../../shared/run-comparison';
import { estimatedCost, type UnitRates } from './usage-price';

export type Row = ComparisonRow;
export type Breakdown = 'model' | 'version' | 'date' | 'tool';
type Cohort = { key: string; first: Row; count: number; strict: boolean };
export type SampleGroup = { key: string; name?: string; items: Row[] };

/** Use the same local calendar days as the usage view, including today.
 * Calendar subtraction also covers daylight-saving changes. */
export function comparisonSince(days: number, now = Date.now()) {
  if (!days) return;
  const start = new Date(now);
  start.setDate(start.getDate() - days + 1);
  start.setHours(0, 0, 0, 0);
  return start.getTime();
}

export function repeatedInputs(rows: readonly Row[]): Cohort[] {
  const strict = new Map<string, Cohort>();
  const questions = new Map<string, Cohort>();
  for (const row of rows) {
    for (const isStrict of [true, false]) {
      const map = isStrict ? strict : questions;
      const key = isStrict ? row.conditions : row.question;
      if (!key) continue;
      const entry = map.get(key);
      if (entry) entry.count++;
      else map.set(key, { key, first: row, count: 1, strict: isStrict });
    }
  }
  const exact = [...strict.values()].filter(group => group.count > 1);
  // If every occurrence already matches the recorded setup, avoid a duplicate choice.
  const loose = [...questions.values()].filter(group => group.count > 1 &&
    (!group.first.conditions || strict.get(group.first.conditions)?.count !== group.count));
  return [...exact, ...loose];
}

export function byScope(rows: readonly Row[], key: string, filter: string) {
  const text = filter.trim().toLowerCase();
  return rows.filter(row => (!key || key === 'mixed' || key === row.question || key === row.conditions) &&
    (!text || [row.title, row.conversation, row.version, ...row.models, ...row.tools.map(tool => tool.name)]
      .some(part => part?.toLowerCase().includes(text))));
}

function localDay(ms: number) {
  const d = new Date(ms);
  const unit = (n: number) => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + unit(d.getMonth() + 1) + '-' + unit(d.getDate());
}

export function breakdown(rows: readonly Row[], axis: Breakdown) {
  const groups = new Map<string, SampleGroup>();
  function add(row: Row, name?: string, key = JSON.stringify(name ?? null)) {
    const entry = groups.get(key);
    if (entry) entry.items.push(row);
    else groups.set(key, { name, key, items: [row] });
  }
  for (const row of rows) {
    if (axis === 'date') add(row, localDay(row.at));
    else if (axis === 'version') add(row, row.version);
    else if (axis === 'tool') {
      for (const tool of row.tools) add(row, tool.name);
    } else if (!row.models.length || row.modelsIncomplete) add(row);
    else add(row, row.models.join(' + '), JSON.stringify(row.models));
  }
  const values = Array.from(groups.values());
  return axis === 'date' ? values.sort((a, b) => b.name!.localeCompare(a.name!))
    : values.sort((a, b) => Number(!a.name) - Number(!b.name) || b.items.length - a.items.length);
}

export function distribution(values: (number | null)[]) {
  const sorted = values.filter((n): n is number => n !== null && Number.isFinite(n) && n >= 0)
    .sort((a, b) => a - b);
  const count = sorted.length;
  const mid = Math.floor(count / 2);
  const median = !count ? null : count % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  return { count, median, p90: count ? sorted[Math.ceil(count * .9) - 1] : null };
}

export function finished(row: Row) {
  return row.state === 'complete' || row.state === 'failed' || row.state === 'cancelled';
}

export type ResultFilter = 'all' | 'attention' | 'failed' | 'mixed' | 'unknown' | 'denied' | 'cancelled' | 'unaccepted' | 'noVerdict';

// The selected tool scopes both counts and issue filters. Goal reviews
// describe the whole request, independent of any individual invocation.
export function callCounts(row: Row, tool?: string) {
  if (tool === undefined) return {
    count: row.toolCount, failed: row.failedTools, mixed: row.mixedTools ?? 0, unknown: row.unknownTools ?? 0,
    denied: row.deniedTools ?? 0, cancelled: row.cancelledTools ?? 0,
  };
  const picked = row.tools.find(item => item.name === tool);
  return {
    count: picked?.count ?? 0, failed: picked?.failed ?? 0, mixed: picked?.mixed ?? 0, unknown: picked?.unknown ?? 0,
    denied: picked?.denied ?? 0, cancelled: picked?.cancelled ?? 0,
  };
}

export function matchesResult(row: Row, filter: ResultFilter, tool?: string): boolean {
  if (filter === 'all') return true;
  if (filter === 'noVerdict') return !row.acceptance;
  const unaccepted = !!(row.acceptance?.failed || row.acceptance?.other);
  if (filter === 'unaccepted') return unaccepted;
  const calls = callCounts(row, tool);
  const failed = !!calls.failed || (!tool && row.state === 'failed');
  const unknown = !!calls.unknown || (!tool && row.state === 'unknown');
  const cancelled = !!calls.cancelled || (!tool && row.state === 'cancelled');
  if (filter === 'failed') return failed;
  if (filter === 'unknown') return unknown;
  if (filter === 'cancelled') return cancelled;
  if (filter === 'mixed' || filter === 'denied') return calls[filter] > 0;
  return failed || unknown || cancelled || !!calls.mixed || !!calls.denied || (!tool && unaccepted);
}

export function summarize(items: readonly Row[], rates?: UnitRates, tool?: string) {
  const closed = items.filter(finished);
  const toolSamples = tool === undefined ? [] : items.flatMap(row =>
    row.tools.filter(sample => sample.name === tool).map(sample => ({ row, sample })));
  const length = tool === undefined ? distribution(closed.map(row => row.elapsedMs))
    : distribution(toolSamples.map(({ row, sample }) =>
      finished(row) && !row.truncated && sample.measured === sample.count ? sample.activeMs : null));
  const counts = items.map(row => callCounts(row, tool));
  const total = (field: keyof ReturnType<typeof callCounts>) => counts.reduce((n, sample) => n + sample[field], 0);
  const reviewed = items.flatMap(row => row.acceptance ? [row.acceptance] : []);
  const retried = closed.filter(row => row.retries !== null && row.retries > 0);
  const tokens = distribution(closed.map(row => row.tokens.partial ? null : row.tokens.totalTokens));
  const costs = rates && distribution(closed.map(row => estimatedCost(row.tokens, rates)));
  return {
    count: items.length, closed: closed.length, length, tokens, costs,
    toolCount: total('count'), failedTools: total('failed'), mixedTools: total('mixed'),
    unknownTools: total('unknown'), cancelledTools: total('cancelled'), deniedTools: total('denied'),
    reviewedRuns: reviewed.length,
    accepted: reviewed.reduce((n, r) => n + r.passed, 0),
    rejected: reviewed.reduce((n, r) => n + r.failed, 0),
    insufficient: reviewed.reduce((n, r) => n + r.other, 0),
    completed: items.filter(row => row.state === 'complete').length,
    failed: items.filter(row => row.state === 'failed').length,
    cancelled: items.filter(row => row.state === 'cancelled').length,
    unknown: items.filter(row => row.state === 'unknown').length,
    retryCount: retried.reduce((total, row) => total + row.retries!, 0),
    retriesKnown: closed.filter(row => row.retries !== null).length,
    afterRetry: retried.filter(row => row.state === 'complete').length,
    retried: retried.length,
    decisions: items.reduce((n, row) => n + row.approvals, 0),
    waiting: distribution(closed.filter(row => row.approvals).map(row => row.waitingMs)),
    approved: items.reduce((n, row) => n + row.reviews.approved, 0),
    denied: items.reduce((n, row) => n + row.reviews.denied, 0),
    pending: items.reduce((n, row) => n + row.reviews.pending, 0),
    deliveries: items.reduce((n, row) => n + row.deliveries, 0),
    truncated: items.filter(row => row.truncated).length,
  };
}
