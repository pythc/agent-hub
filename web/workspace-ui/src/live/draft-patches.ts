import type { RecordedLink, ReferenceUpdate } from '../../../../src/patch-reference.ts';
import type { Message } from './contracts.ts';
import { patchHref, patchLink } from './patch-view.ts';

// Only the review action supplies a source. The composer never discovers
// references by parsing user input, clipboard text or a restored message.
export type PatchSource = { origin: RecordedLink; path: string; scope: string; since: number };
export type PatchCheck = Exclude<ReferenceUpdate, { state: 'current' }> | { state: 'error' | 'retrying' };
export type DraftPatch = PatchSource & { href: string; checked: number; notice?: PatchCheck };
export type PatchMark = { start: number; end: number; patch: DraftPatch; badge?: number; lead?: string; lineAdded?: boolean };

type TextDraft = { text: string; patches?: PatchMark[] };
type Destination = Omit<PatchSource, 'since'>;
const linkHref = ({ patchId, net, position }: RecordedLink) =>
  patchHref(patchId, net, position?.hunk, position?.line);

function uniqueLink(text: string, href: string) {
  // Line 2, line 20 and the range 2–4 are different review locations.
  const end = '](' + href + ')';
  const at = text.indexOf(end);
  return at >= 0 && at === text.lastIndexOf(end);
}

function exactMatch(patch: DraftPatch, destination: Destination) {
  const { notice, scope, path } = patch;
  const from = patch.origin.position?.line, to = destination.origin.position?.line;
  return notice?.state === 'updated' && (notice.outcome === 'same' || notice.outcome === 'edited') &&
    scope === destination.scope && destination.path === (notice.renamedTo ?? path) &&
    from && to?.side === 'next' && (from.end ?? from.number) - from.number === (to.end ?? to.number) - to.number &&
    linkHref(notice.latest) === linkHref(destination.origin);
}

// Keep the ordinary "Quote" action available. Offer a replacement only for
// a single intact draft quote opened from its notice, never from a chat link.
export function draftMatch(draft: TextDraft, href: string, destination: Destination, messages: Receipt[], hasMore = false) {
  const patch = draft.patches?.find(mark => mark.patch.href === href)?.patch;
  if (patch && exactMatch(patch, destination) && uniqueLink(draft.text, href) &&
      pendingRevision(patch, messages, hasMore) == null) return patch;
}

export function insertReference(draft: TextDraft, value: string, source?: PatchSource, replace?: DraftPatch): TextDraft {
  const prefix = draft.text && !draft.text.endsWith('\n') ? draft.text + '\n' : draft.text;
  const append = { text: prefix + value };
  if (!source) return replace ? draft : append;
  const href = linkHref(source.origin);
  // Track the generated literal path and Markdown link together. Changing
  // either removes the mark. A user's lead-in and comments remain outside.
  const start = value.indexOf('`'), end = value.trimEnd().length;
  if (!patchLink(href) || start < 0 || !value.slice(start, end).endsWith('](' + href + ')'))
    return replace ? draft : append;

  // Two clicks on the same location share one check while either link remains.
  const marks = draft.patches ?? [];
  const patch = marks.find(mark => mark.patch.href === href)?.patch ??
    { ...source, href, checked: source.since };
  if (!replace) {
    // Keep the visible number stable when another quote is removed or moved.
    let badge = marks.reduce((max, mark) => Math.max(max, mark.badge ?? 0), 0) + 1;
    while (draft.text.includes('〔' + badge + '〕')) badge++;
    return { ...append, patches: [...marks, {
      start: prefix.length + start, end: prefix.length + end, patch, badge, lead: value.slice(0, start), lineAdded: prefix.length > draft.text.length,
    }] };
  }

  // A stale click must never append, replace a different quote, or overwrite a
  // concurrent manual edit. Check the identity again inside the draft reducer.
  const target = marks.find(mark => mark.patch === replace);
  if (!target || !exactMatch(replace, source) || !uniqueLink(draft.text, replace.href) ||
      !draft.text.slice(target.start, target.end).endsWith('](' + replace.href + ')')) return draft;
  const text = draft.text.slice(0, target.start) + value.slice(start, end) + draft.text.slice(target.end);
  const delta = text.length - draft.text.length;
  return { text, patches: marks.map(mark => mark === target ? { ...mark, end: mark.end + delta, patch }
    : mark.start >= target.end ? { ...mark, start: mark.start + delta, end: mark.end + delta } : mark) };
}

// A single input edit can shift a marked Markdown link. Drop the mark if the edit
// touches the link itself. Pasting a deleted link back does not revive the check.
export function moveMarks(marks: PatchMark[] | undefined, before: string, after: string) {
  if (!marks?.length || before === after) return marks;
  if (!after) return;
  const length = Math.min(before.length, after.length), delta = after.length - before.length;
  let left = 0, right = before.length;
  while (left < length && before[left] === after[left]) left++;
  while (right > left && right + delta > left && before[right - 1] === after[right + delta - 1]) right--;
  if (marks.every(mark => mark.end <= left)) return marks;
  const kept: PatchMark[] = [];
  for (const mark of marks) {
    if (mark.end <= left) kept.push(mark);
    else if (mark.start >= right) kept.push({ ...mark, start: mark.start + delta, end: mark.end + delta });
  }
  return kept.length ? kept : undefined;
}

type Receipt = Pick<Message, 'sequence' | 'ticketId' | 'speaker' | 'fileChanges'>;

// Sequence numbers belong to one conversation. An older page, a newer chat
// message without a patch, or an edit by another worker cannot advance a quote.
export function pendingRevision(patch: DraftPatch, messages: Receipt[], hasMore = false) {
  let revision = patch.notice?.state === 'retrying' ? patch.checked : undefined;
  const newest = messages.at(-1)?.sequence;
  if (!newest || newest <= patch.checked) return revision;
  // Another conversation can stay selected long enough that an entire edit
  // leaves this chat's recent page. Check once across the skipped window.
  if (hasMore && messages[0]!.sequence > patch.checked + 1) return newest;
  let found = false, path = patch.path;
  for (const message of messages) {
    if (!message.fileChanges?.length || (message.ticketId ?? message.speaker?.id ?? 'direct') !== patch.scope) continue;
    for (const file of message.fileChanges) {
      if (file.id === patch.origin.patchId) { found = true; continue; }
      const renamed = file.change === 'renamed' || (!file.change && file.previousPath);
      const outgoing = renamed && file.previousPath === path;
      // Only skip unrelated paths when the original receipt and the intervening
      // renames are visible. The server verifies the actual lineage and location.
      if (message.sequence > patch.checked &&
          (!found || file.path === path || outgoing || (renamed && !file.previousPath))) {
        revision = Math.max(revision ?? 0, message.sequence);
      }
      if (outgoing) path = file.path;
    }
  }
  return revision;
}

export function checkedPatch(patch: DraftPatch, checked: number, messages: Receipt[], data: ReferenceUpdate,
  earlierSequence?: number): DraftPatch {
  if (data.state === 'current') return { ...patch, checked, notice: undefined };
  if (data.state === 'updated') {
    // A deliberately quoted historical version may already have successors.
    // Never attribute those earlier changes to time spent editing this draft.
    const receipt = messages.find(m => m.fileChanges?.some(file => file.id === data.latest.patchId));
    const sequence = receipt?.sequence ?? earlierSequence;
    if (!sequence || sequence <= patch.since) return { ...patch, checked, notice: undefined };
  }
  return { ...patch, checked, notice: data };
}
