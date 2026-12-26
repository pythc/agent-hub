import { useCallback, useReducer, type SetStateAction } from 'react';
import type { ChatSkillItem, QuotedMessageRef } from '../data/harness';

type Draft = {
  text: string;
  skill: ChatSkillItem | null;
  quote: QuotedMessageRef | null;
  planMode: boolean;
};
type Drafts = ReadonlyMap<string, Draft>;
type Change =
  | { type: 'edit'; id: string; update: (current: Draft) => Draft }
  | { type: 'settle'; id: string; sent: Draft; received: boolean }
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
    // The initial blank conversation acquires an ID on its first upload/send.
    const initial = next.get('');
    if (!initial || !id || next.has(id)) return previous;
    next.delete('');
    next.set(id, initial);
    return next;
  }
  const current = previous.get(id) ?? empty;
  let value: Draft;
  if (change.type === 'edit') value = change.update(current);
  else if (!change.received) {
    // A slow failed request must not replace text typed after pressing Send.
    if (current.text) return previous;
    value = { ...current, text: change.sent.text };
  } else {
    value = {
      text: current.text,
      quote: current.quote === change.sent.quote ? null : current.quote,
      skill: current.skill === change.sent.skill ? null : current.skill,
      planMode: current.planMode === change.sent.planMode ? false : current.planMode,
    };
  }
  if (!value.text && !value.skill && !value.quote && !value.planMode) next.delete(id);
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
  const settle = useCallback((id: string, sent: Draft, received: boolean) =>
    dispatch({ type: 'settle', id, sent, received }), []);
  return {
    ...current, adopt, remove, setText, settle,
    clear: () => dispatch({ type: 'clear' }),
    setSkill: (skill: ChatSkillItem | null) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, skill }) }),
    setQuote: (quote: QuotedMessageRef | null) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, quote }) }),
    setPlanMode: (planMode: boolean) => dispatch({ type: 'edit', id, update: draft => ({ ...draft, planMode }) }),
  };
}
