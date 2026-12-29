import { parseHunks, type PatchHunk } from '../../../../src/worker-patch.ts';
import { validPatchCoordinates, type RecordedLink as PatchLink, type ReferenceLine as PatchLine, type ReferencePosition as PatchPosition } from '../../../../src/patch-reference.ts';

export type { PatchLine, PatchPosition, PatchLink };

// No host, conversation, file path, query, or action can be supplied by a link.
// The ID is only ever looked up in the currently open conversation on user click.
export function patchLink(href: string): PatchLink | undefined {
  const match = /^#patch\/([\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12})\/(edit|net)(?:\/h([1-9]\d{0,5})(?:\/(old|next)\/([1-9]\d{0,9})(?:-([1-9]\d{0,9}))?)?)?$/.exec(href);
  if (!match) return;
  const line: PatchLine | undefined = match[4] ? { side: match[4] as PatchLine['side'], number: Number(match[5]) } : undefined;
  if (line && match[6]) {
    line.end = Number(match[6]);
    if (line.end <= line.number) return;
  }
  const position = match[3] ? { hunk: Number(match[3]) - 1, line } : undefined;
  return { patchId: match[1]!, net: match[2] === 'net', position };
}

export function patchHref(id: string, net: boolean, hunk?: number, line?: PatchLine) {
  const path = '#patch/' + id + (net ? '/net' : '/edit');
  if (hunk === undefined) return path;
  const span = line?.end == null ? '' : '-' + line.end;
  return path + '/h' + (hunk + 1) + (line ? '/' + line.side + '/' + line.number + span : '');
}

export type PatchCell = { kind: 'add' | 'remove' | 'same'; code: string; old?: number; next?: number; marker?: string };
type Row = [PatchCell | undefined, PatchCell?];
type Block = { hunk: PatchHunk; index: number; rows: Row[]; offset: number; verified: boolean };
const pageSize = 360;

// In split mode align each contiguous replacement run before emitting its next
// context line. Unbalanced insertions/deletions leave a real blank on one side.
export function patchRows(hunk: PatchHunk, split: boolean) {
  let old = hunk.oldStart, next = hunk.newStart;
  const rows: Row[] = [];
  const removed: PatchCell[] = [], added: PatchCell[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push([removed[i], added[i]]);
    removed.length = added.length = 0;
  }
  let last: PatchCell | undefined;
  for (const line of hunk.lines) {
    if (line.startsWith('\\')) {
      if (last) last.marker = line;
      continue;
    }
    const code = line.slice(1);
    if (line[0] === '-') last = { kind: 'remove', old: old++, code };
    else if (line[0] === '+') last = { kind: 'add', next: next++, code };
    else last = { kind: 'same', old: old++, next: next++, code };
    if (!split) rows.push([last]);
    else if (last.kind === 'same') { flush(); rows.push([last, last]); }
    else if (last.kind === 'remove') removed.push(last);
    else added.push(last);
  }
  flush();
  return {
    rows,
    complete: (hunk.oldCount == null || old - hunk.oldStart === hunk.oldCount)
      && (hunk.newCount == null || next - hunk.newStart === hunk.newCount),
  };
}

export function patchPages(text: string, split: boolean) {
  const meta = text.split(/^@@ /m, 1)[0]!;
  const binary = /^(Binary files |GIT binary patch)/m.test(meta);
  const summary = meta.split('\n').filter(line =>
    /^(new file mode|deleted file mode|old mode|new mode|similarity index|rename from|rename to|copy from|copy to|Binary files) /.test(line));
  const hunks = binary ? [] : parseHunks(text);
  const pages: Block[][] = [[]];
  const positions: number[] = [];
  const verified = validPatchCoordinates(text, hunks);
  let used = 0, incomplete = false;
  for (const [index, hunk] of hunks.entries()) {
    const { rows, complete } = patchRows(hunk, split);
    if (!complete || !rows.length) incomplete = true;
    if (used && used + rows.length > pageSize) { pages.push([]); used = 0; }
    positions.push(pages.length - 1);
    for (let offset = 0; offset < rows.length; offset += pageSize) {
      if (offset) { pages.push([]); used = 0; }
      const chunk = rows.slice(offset, offset + pageSize);
      pages.at(-1)!.push({ hunk, index, rows: chunk, offset, verified });
      used += chunk.length;
    }
  }
  return { pages, positions, binary, summary, incomplete, hunks, verified };
}

export function patchPageFor(pages: Block[][], position: PatchPosition) {
  const { hunk, line } = position;
  const locate = (number?: number) => pages.findIndex(page => page.some(block => block.index === hunk &&
    (line?.end == null || block.verified) && (!line ||
      block.rows.some(pair => pair.some(cell => cell?.[line.side] === number)))));
  // A partial or malformed range must not fall back to its first line.
  if (line?.end != null && (line.end <= line.number || locate(line.end) < 0)) return -1;
  return locate(line?.number);
}
