import type { PatchLine } from './patch-view.ts';

export type LinePoint = Pick<PatchLine, 'number' | 'side'> & { hunk: number };
export type Selection = { start?: LinePoint; last?: number; issue?: 'incomplete' | 'single' | 'side' | 'hunk' };

// Keep the original end fixed while extending or reversing a selection. A
// rejected endpoint never leaves an earlier, valid selection ready to quote.
export function selectEndpoint(start: LinePoint | undefined, point: LinePoint, count: number): Selection {
  if (start && point.hunk !== start.hunk) return { start, issue: 'hunk' };
  if (start && point.side !== start.side) return { start, issue: 'side' };
  if (!count || point.number < 1) return { start, issue: 'incomplete' };
  if (count === 1) return { issue: 'single' };
  if (!start || start.number === point.number) return { start: start ?? point };
  return { start, last: point.number };
}

export function selectedLines(selection?: Selection): PatchLine | undefined {
  if (!selection?.start) return;
  const { start: { side, number }, last } = selection;
  if (last == null) return { side, number };
  return { side, number: Math.min(number, last), end: Math.max(number, last) };
}

export function includesLine(lines: PatchLine | undefined, side: PatchLine['side'], n: number) {
  return lines?.side === side && lines.number <= n && n <= (lines.end ?? lines.number);
}
