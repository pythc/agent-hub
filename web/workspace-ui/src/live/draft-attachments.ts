import { useCallback, useLayoutEffect, useReducer, useState } from 'react';
import type { AttachedFileItem } from '../data/harness';
import type { Attachment } from './contracts';
import { request, threadPath } from './api';

export function draftAttachment(file: Attachment, conversationId: string): AttachedFileItem {
  return {
    id: file.id, name: file.name, sizeBytes: file.bytes, conversationId,
    previewUrl: file.mimeType?.startsWith('image/') ? file.thumbnailUrl ?? file.previewUrl : undefined,
  };
}

type Files = {
  status: 'loading' | 'ready' | 'failed';
  files: AttachedFileItem[];
  touched?: Set<string>;
};
type State = ReadonlyMap<string, Files>;
type Change =
  | { type: 'read' | 'failed' | 'useShown' | 'forget'; id: string }
  | { type: 'loaded' | 'add'; id: string; files: AttachedFileItem[] }
  | { type: 'remove'; id: string; ids: string[] };

// A list response can predate an upload, an explicit removal or a send receipt.
// Only server entries untouched since this read began can replace local state.
export function attachmentDrafts(previous: State, change: Change): State {
  const { id } = change;
  const next = new Map(previous);
  const current = previous.get(id) ?? { status: 'loading', files: [] };
  switch (change.type) {
    case 'forget':
      next.delete(id);
      break;
    case 'read':
      next.set(id, { status: 'loading', files: current.files, touched: new Set() });
      break;
    case 'failed':
    case 'useShown':
      next.set(id, { status: change.type === 'failed' ? 'failed' : 'ready', files: current.files });
      break;
    case 'loaded': {
      const files = change.files.filter(file => !current.touched?.has(file.id));
      files.push(...current.files.filter(file => current.touched?.has(file.id)));
      next.set(id, { status: 'ready', files });
      break;
    }
    case 'remove':
    case 'add': {
      if (!previous.has(id) && change.type === 'remove') return previous;
      const files = new Map(current.files.map(file => [file.id, file]));
      const touched = current.touched && new Set(current.touched);
      if (change.type === 'remove') {
        for (const key of change.ids) { files.delete(key); touched?.add(key); }
      } else {
        for (const file of change.files) { files.set(file.id, file); touched?.add(file.id); }
      }
      next.set(id, { ...current, files: [...files.values()], touched });
      break;
    }
  }
  return next;
}

export function useDraftAttachments(selected: string) {
  const [drafts, update] = useReducer(attachmentDrafts, new Map<string, Files>());
  const [retry, reload] = useState(0);
  useLayoutEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    const { signal } = controller;
    const id = selected;
    update({ type: 'read', id });
    const timer = window.setTimeout(() => {
      controller.abort();
      update({ type: 'failed', id });
    }, 15_000);
    void request<{ attachments: Attachment[] }>(threadPath(id, '/attachments'), { signal })
      .then(value => {
        if (!signal.aborted) update({ type: 'loaded', id, files: value.attachments.map(file => draftAttachment(file, id)) });
      })
      .catch(() => { if (!signal.aborted) update({ type: 'failed', id }); })
      .finally(() => window.clearTimeout(timer));
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [selected, retry]);

  const current = drafts.get(selected);
  return {
    files: current?.files ?? [],
    status: selected ? current?.status ?? 'loading' : 'ready',
    retry: () => reload(n => n + 1),
    useShown: () => update({ type: 'useShown', id: selected }),
    update,
    detach: useCallback((id: string, ids: string[]) => {
      if (ids.length) update({ type: 'remove', id, ids });
    }, []),
  };
}
