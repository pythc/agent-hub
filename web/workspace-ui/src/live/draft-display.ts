import { moveMarks, type PatchMark } from './draft-patches.ts';

export type DisplayPatch = PatchMark & { badge: number; original: PatchMark };
const token = (badge: number) => '〔' + badge + '〕';

// Only references inserted by FileChanges participate. The send body,
// review checks and recovery always see the original Markdown.
export function draftDisplay(raw: string, marks?: PatchMark[]) {
  let text = '', offset = 0;
  const items: DisplayPatch[] = [];
  for (const mark of marks ?? []) {
    const { badge, start, end, patch } = mark;
    if (!badge || start < offset || end > raw.length || raw.includes(token(badge)) ||
        !raw.slice(start, end).endsWith('](' + patch.href + ')')) continue;
    text += raw.slice(offset, start);
    const at = text.length;
    text += token(badge);
    items.push({ ...mark, original: mark, badge, start: at, end: text.length });
    offset = end;
  }
  text += raw.slice(offset);
  const literals = new Map(items.map(item => [item.badge, raw.slice(item.original.start, item.original.end)]));

  // Preserve intact marks on either side of one native textarea edit.
  // Never substitute tokens by searching for them in user input.
  function expand(value: string, active: PatchMark[]) {
    let result = '', from = 0;
    for (const { start, end, badge } of active) {
      if (!badge || !literals.has(badge)) continue;
      result += value.slice(from, start) + literals.get(badge);
      from = end;
    }
    return result + value.slice(from);
  }
  function edit(value: string) {
    if (value === text) return raw;
    return expand(value, moveMarks(items, text, value) ?? []);
  }
  function copy(start: number, end: number) {
    const contained = items.filter(m => m.start >= start && m.end <= end);
    return contained.length ? expand(text.slice(start, end), contained.map(m =>
      ({ ...m, start: m.start - start, end: m.end - start }))) : undefined;
  }
  return { text, items, edit, copy };
}

// Only remove the generated lead-in if its line prefix is unchanged.
export function withoutReference(text: string, mark: PatchMark, marks: PatchMark[]) {
  const { start, end, lead, lineAdded } = mark;
  const line = text.lastIndexOf('\n', start - 1) + 1;
  const intro = lead && text.slice(line, start) === lead;
  const from = intro ? line : start;
  const to = end + (intro && text[end] === ' ' ? 1 : 0);
  const left = intro && lineAdded && to === text.length && from > 0 ? from - 1 : from;
  const right = intro && text[to] === '\n' ? to + 1 : to;
  const removed = right - left;
  // A textual diff cannot distinguish two adjacent identical insertions.
  const kept = marks.filter(m => m !== mark).map(m => m.start < right ? m :
    { ...m, start: m.start - removed, end: m.end - removed });
  return { text: text.slice(0, left) + text.slice(right), patches: kept.length ? kept : undefined };
}
