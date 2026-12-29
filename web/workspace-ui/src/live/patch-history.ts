import { useCallback, useEffect, useRef, useState } from 'react';
import type { PatchHunk, PatchNet, PatchQuery, PatchVersion } from '../../../../src/worker-patch.ts';
import { patchHref, type PatchLine, type PatchLink } from './patch-view.ts';
import { request, threadPath, WorkspaceRequestError } from './api.ts';

export type { PatchVersion };
type Page = { items: PatchVersion[]; before?: string };
type State = Page & { key: string; loading?: boolean; error?: boolean; focusMissing?: boolean; latest?: string };

// Deep links can pin an edit that predates the next page. Restore receipt order
// after appending each page, even for multiple edits with the same millisecond.
export function orderPatches(items: PatchVersion[]) {
  const unique = new Map(items.map(item => [item.id, item]));
  const ranked = [...unique.values()].map(item => {
    const [sequence = 0, position = 0] = item.cursor.split(':').map(Number);
    return { item, sequence, position };
  });
  return ranked.sort((a, b) => b.sequence - a.sequence || b.position - a.position).map(entry => entry.item);
}

export function patchGroups(items: PatchVersion[]) {
  const byFile = new Map<string, PatchVersion[]>();
  for (const entry of items) {
    const key = JSON.stringify([entry.scope, entry.path]);
    const versions = byFile.get(key) ?? [];
    versions.push(entry);
    byFile.set(key, versions);
  }
  return [...byFile.entries()].map(([key, versions]) => ({ key, versions }));
}

function historyPath(conversation: string, filters: PatchQuery) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) if (value) query.set(key, value);
  return threadPath(conversation, '/patches') + '?' + query;
}

export async function readPatchVersion(conversation: string, patchId: string, signal: AbortSignal) {
  const page = await request<Page>(historyPath(conversation, { patchId }), { signal });
  return page.items.find(item => item.id === patchId);
}

export function usePatchHistory(conversation: string, latest: string | undefined, filters: PatchQuery, focus?: string) {
  const url = historyPath(conversation, filters);
  const key = url + '#' + (focus ?? '');
  const [data, setData] = useState<State>();
  const controller = useRef<AbortController>();
  const latestRef = useRef(latest);
  latestRef.current = latest;
  const load = useCallback(async (before?: string) => {
    controller.current?.abort();
    const c = controller.current = new AbortController();
    const signal = c.signal, observed = latestRef.current;
    setData(old => ({ ...(old?.key === key ? old : { key, items: [] }), loading: true, error: false }));
    try {
      const page = await request<Page>(url + (before ? '&before=' + encodeURIComponent(before) : ''), { signal });
      // A checkpoint can point outside the current history page. Keep the exact
      // version accessible without walking all pages or silently opening latest.
      let pinned: PatchVersion | undefined;
      let focusMissing = false;
      if (!before && focus && !page.items.some(item => item.id === focus)) {
        try {
          pinned = await readPatchVersion(conversation, focus, signal);
          focusMissing = !pinned;
        } catch (error) {
          if (!(error instanceof WorkspaceRequestError && error.status === 404)) throw error;
          focusMissing = true;
        }
      }
      if (signal.aborted) return;
      setData(old => {
        const previous = before && old?.key === key ? old : undefined;
        const items = [...(previous?.items ?? []), ...page.items];
        if (pinned) items.push(pinned);
        return { key, items: orderPatches(items), before: page.before,
          focusMissing: previous?.focusMissing ?? focusMissing, latest: previous ? previous.latest : observed };
      });
    } catch {
      if (!signal.aborted) setData(old => old?.key === key ? { ...old, loading: false, error: true } : old);
    }
  }, [url, key, conversation, focus]);

  useEffect(() => {
    void load();
    return () => controller.current?.abort();
  }, [load]);
  const view: State = data?.key === key ? data : { key, items: [], loading: true };
  const fresh = !!latest && latest !== view.latest && !view.loading && !view.error;
  // Update an empty panel in place. A newly arriving edit must not replace the
  // version someone is reading, commenting on, copying or marking as viewed.
  useEffect(() => {
    if (fresh && !view.items.length) void load();
  }, [fresh, load, view.items.length]);
  return { ...view, fresh, load };
}

export const patchPath = (conversation: string, patch: string) =>
  threadPath(conversation, '/patches/' + encodeURIComponent(patch));

export function patchReferencePath(conversation: string, link: PatchLink) {
  const query = new URLSearchParams({ kind: link.net ? 'net' : 'edit' });
  const position = link.position;
  if (position) query.set('hunk', String(position.hunk));
  if (position?.line) {
    query.set('side', position.line.side);
    query.set('line', String(position.line.number));
    if (position.line.end != null) query.set('end', String(position.line.end));
  }
  return patchPath(conversation, link.patchId) + '/reference?' + query;
}

type Detail = (PatchNet & { count?: number; latest?: string }) | { state: 'error' };
const maxBytes = 2 * 1024 * 1024;

// The original remains downloadable even when a diff is too large for the DOM.
async function fetchDetail(path: string, net: boolean, through: boolean, bytes: number | undefined, signal: AbortSignal): Promise<Detail> {
  const large = { state: 'unavailable', reason: 'large' } as const;
  if ((bytes ?? 0) > maxBytes) return large;
  let detail: Detail;
  if (net) {
    try {
      detail = await request<Detail>(path + '/net' + (through ? '?through=1' : ''), { signal });
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.status === 404) return { state: 'unavailable', reason: 'missing' };
      throw error;
    }
  } else {
    const response = await fetch(path, { credentials: 'same-origin', signal });
    if (!response.ok || !response.headers.get('content-type')?.startsWith('text/plain')) {
      if (response.status === 404) return { state: 'unavailable', reason: 'missing' };
      return { state: 'error' };
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body?.cancel();
      return large;
    }
    detail = { state: 'changed', text: await response.text(), added: 0, removed: 0 };
  }
  if (detail.state === 'changed') {
    if (detail.text.length > maxBytes) return large;
    let count = 0;
    for (let i = detail.text.indexOf('\n'); i >= 0; i = detail.text.indexOf('\n', i + 1)) {
      if (++count > 80_000) return large;
    }
  }
  return detail;
}

export function usePatchDetail(conversation: string, version: PatchVersion, net: boolean, through: boolean) {
  const path = patchPath(conversation, version.id);
  const [attempt, retry] = useState(0);
  const [detail, setDetail] = useState<Detail>();
  useEffect(() => {
    const c = new AbortController();
    setDetail(undefined);
    fetchDetail(path, net, through, version.bytes, c.signal)
      .then(data => { if (!c.signal.aborted) setDetail(data); })
      .catch(() => { if (!c.signal.aborted) setDetail({ state: 'error' }); });
    return () => c.abort();
  }, [path, net, through, version.bytes, attempt]);
  return { detail, retry: () => retry(n => n + 1), download: path + '?download=1' };
}

export function patchReference(version: PatchVersion, t: (key: string) => string, hunk?: PatchHunk,
  index?: number, net = false, line?: PatchLine) {
  // Quote paths as literal text, including unusual Markdown or direction controls.
  const path = '`' + JSON.stringify(version.path).replace(/[`\u202a-\u202e\u2066-\u2069]/g,
    ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0')) + '`';
  const reference = net ? t('本轮净变化，截至补丁') + ' ' + version.id.slice(0, 8) : t('补丁');
  const range = hunk?.header?.match(/^@@ .+? @@/)?.[0];
  const anchor = index === undefined ? ''
    : ' · ' + t('第 {n} 处').replace('{n}', String(index + 1)) + (range ? ' ' + range : '');
  const label = line?.end != null
    ? t(line.side === 'old' ? '原文第 {n}–{end} 行' : '改后第 {n}–{end} 行')
    : t(line?.side === 'old' ? '原文第 {n} 行' : '改后第 {n} 行');
  const position = line ? ' · ' + label.replace('{n}', String(line.number)).replace('{end}', String(line.end)) : '';
  const link = patchHref(version.id, net, index, line);
  return t('请审阅') + ' ' + path + ' [' + reference + anchor + position + '](' + link + ') ';
}
