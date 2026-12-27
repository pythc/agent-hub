import type { CallWindow } from '../../../../src/chat-call-search.ts';

const minute = 60_000;
const day = minute * 24 * 60;
const maxTime = 8_640_000_000_000_001;
const offset = (instant: number) => new Date(instant).getTimezoneOffset() * minute;
const local = (instant: number) => instant - offset(instant);

// datetime-local has no zone. An OS picker may accept minutes in a spring
// gap, and Date alone silently normalizes them to another time.
function wallMinute(text: string) {
  const value = text.replace(' ', 'T');
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return NaN;
  const wall = Date.parse(value + ':00Z');
  const instant = Date.parse(value + ':00');
  return Number.isFinite(wall) && new Date(wall).toISOString().slice(0, 16) === value &&
    local(instant) === wall ? wall : NaN;
}

// Find UTC instants at which a comparison to this wall-clock boundary
// changes. Only the day either side can contain an offset transition.
// Check by minute on transition days, including half-hour rollbacks.
function crossings(boundary: number) {
  const lo = boundary - day, hi = boundary + day;
  if (offset(lo) === offset(hi)) return [boundary + offset(lo)];
  const result: number[] = [];
  let reached = false;
  for (let instant = lo; instant <= hi; instant += minute) {
    const next = local(instant) >= boundary;
    if (next !== reached) result.push(instant);
    reached = next;
  }
  return result;
}

export function callRange(start: string, end: string): { windows?: CallWindow[]; error?: string } {
  if (!start && !end) return {};
  const from = start ? wallMinute(start) : -Infinity;
  const to = end ? wallMinute(end) + minute : Infinity;
  if (Number.isNaN(from) || Number.isNaN(to)) return { error: '本地时间无效，请检查日期和时区。' };
  if (from >= to) return { error: '结束时间早于开始时间。' };
  const edges = [...(start ? crossings(from) : []), ...(end ? crossings(to) : [])]
    .filter(value => value > 0 && value < maxTime).sort((a, b) => a - b);
  const windows: CallWindow[] = [];
  let left = 0;
  for (const right of [...edges, maxTime]) {
    const wall = local(left);
    if (left < right && wall >= from && wall < to) windows.push([left, right]);
    left = right;
  }
  return { windows };
}
