import { useCallback, useReducer, type SetStateAction } from 'react';
import type { ChatSkillItem, QuotedMessageRef } from '../data/harness';
import { withoutReference } from './draft-display.ts';
import { insertReference, moveMarks, type DraftPatch, type PatchMark, type PatchSource } from './draft-patches.ts';

type Draft = {
  text: string;
  skill: ChatSkillItem | null;
  quote: QuotedMessageRef | null;
  planMode: boolean;
  patches?: PatchMark[];
  rejected?: string[];
  rejectedPatches?: (PatchMark[] | undefined)[];
};
type Drafts = ReadonlyMap<string, Draft>;
type Change =
  | { type: 'edit'; id: string; update: (current: Draft) => Draft }
  | { type: 'settle'; id: string; sent: Draft; received: boolean }
  | { type: 'rejectAction'; id: string; text: string; insert: boolean; index?: number }
  | { type: 'create'; id: string }
  | { type: 'remove'; id: string }
  | { type: 'clear' };
const empty: Draft = { text: '', skill: null, quote: null, planMode: false };

// Unsent text and quotes live only in this browser tab. Attachments stay with
// their server conversation and are refreshed by useWorkspace on selection.
export function reduceDrafts(previous: Drafts, change: Change): Drafts {
  if (change.type === 'clear') return new Map();
  const { id } = change;
  const next = new Map(previous);
  if (change.type === 'remove') {
    next.delete(id);
    return next;
  }
  if (change.type === 'create') {
    // A model choice, first upload or send can all assign the initial ID.
    const initial = next.get('');
    if (!initial || !id || next.has(id)) return previous;
    next.delete('');
    next.set(id, initial);
    return next;
  }
  const current = previous.get(id) ?? empty;
  let value: Draft;
  if (change.type === 'edit') {
    value = change.update(current);
    if (current.patches && current.patches === value.patches && current.text !== value.text)
      value = { ...value, patches: moveMarks(current.patches, current.text, value.text) };
  } else if (change.type === 'rejectAction') {
    const index = change.index ?? 0;
    if (!current.rejected || current.rejected[index] !== change.text) return previous;
    const { rejected, rejectedPatches, ...draft } = current;
    const text = change.insert ? [change.text, draft.text].filter(Boolean).join('\n\n') : draft.text;
    const remaining = rejectedPatches?.filter((_, i) => i !== index);
    value = {
      ...draft, text,
      ...(rejected.length > 1 && { rejected: rejected.filter((_, i) => i !== index) }),
      ...(remaining?.some(Boolean) && { rejectedPatches: remaining }),
    };
    if (change.insert && (draft.patches || rejectedPatches?.[index])) {
      const shift = text.length - draft.text.length;
      // A rejected message and an independently started draft may have
      // quoted the very same location. Share one check and one notice.
      const active = new Map(draft.patches?.map(mark => [mark.patch.href, mark.patch]));
      const badges = new Set(draft.patches?.map(mark => mark.badge));
      const restored = (rejectedPatches?.[index] ?? []).map(mark => {
        let badge = mark.badge;
        if (badge != null) {
          while (badges.has(badge) || text.includes('〔' + badge + '〕')) badge++;
          badges.add(badge);
        }
        return { ...mark, badge, patch: active.get(mark.patch.href) ?? mark.patch };
      });
      value.patches = [...restored, ...(draft.patches ?? []).map(mark =>
        ({ ...mark, start: mark.start + shift, end: mark.end + shift }))];
    }
  } else if (!change.received) {
    // Preserve both texts if another draft was started while the server
    // rejected the first one. Never turn the failure into an automatic resend.
    if (current.text && current.text !== change.sent.text) {
      const rejected = current.rejected ?? [];
      value = { ...current, rejected: [...rejected, change.sent.text] };
      if (change.sent.patches || current.rejectedPatches)
        value.rejectedPatches = [...(current.rejectedPatches ?? rejected.map(() => undefined)), change.sent.patches];
    } else value = { ...current, text: change.sent.text, ...(!current.text && change.sent.patches && { patches: change.sent.patches }) };
  } else {
    value = {
      ...current,
      quote: current.quote === change.sent.quote ? null : current.quote,
      skill: current.skill === change.sent.skill ? null : current.skill,
      planMode: current.planMode === change.sent.planMode ? false : current.planMode,
    };
  }
  if (!value.text && !value.skill && !value.quote && !value.planMode && !value.rejected) next.delete(id);
  else next.set(id, value);
  return next;
}

export function useConversationDrafts(id: string) {
  const [drafts, dispatch] = useReducer(reduceDrafts, new Map<string, Draft>());
  const current = drafts.get(id) ?? empty;
  const adopt = useCallback((id: string) => dispatch({ type: 'create', id }), []);
  const remove = useCallback((id: string) => dispatch({ type: 'remove', id }), []);
  const setText = useCallback((value: SetStateAction<string>, target = id) => dispatch({
    type: 'edit', id: target,
    update: draft => ({ ...draft, text: typeof value === 'function' ? value(draft.text) : value }),
  }), [id]);
  const insert = useCallback((text: string, source?: PatchSource, replace?: DraftPatch) => dispatch({
    type: 'edit', id, update: draft => ({ ...draft, ...insertReference(draft, text, source, replace) }),
  }), [id]);
  const removePatch = useCallback((mark: PatchMark) => dispatch({
    type: 'edit', id, update: draft => draft.patches?.includes(mark)
      ? { ...draft, ...withoutReference(draft.text, mark, draft.patches) } : draft,
  }), [id]);
  const updatePatch = useCallback((patch: DraftPatch, next: DraftPatch) => dispatch({
    type: 'edit', id, update: draft => draft.patches?.some(mark => mark.patch === patch)
      ? { ...draft, patches: draft.patches.map(mark => mark.patch === patch ? { ...mark, patch: next } : mark) }
      : draft,
  }), [id]);
  const settle = useCallback((id: string, sent: Draft, received: boolean) =>
    dispatch({ type: 'settle', id, sent, received }), []);
  return {
    ...current, adopt, remove, setText, settle, insert, updatePatch, removePatch,
    resolveRejection: (text: string, index: number, insert: boolean) =>
      dispatch({ type: 'rejectAction', id, text, index, insert }),
    clear: () => dispatch({ type: 'clear' }),
    setSkill: (skill: ChatSkillItem | null) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, skill }) }),
    setQuote: (quote: QuotedMessageRef | null) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, quote }) }),
    setPlanMode: (planMode: boolean) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, planMode }) }),
  };
}
