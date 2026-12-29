import { useEffect, useMemo, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import type { ReferenceLine, ReferenceUpdate } from '../../../../src/patch-reference.ts';
import type { useWorkspaceData } from '../live/WorkspaceData';
import { request } from '../live/api';
import { checkedPatch, pendingRevision, type DraftPatch } from '../live/draft-patches';
import { useOpenDiff } from '../live/diff-navigation';
import { useUiText } from '../live/interfaceText';
import { patchReferencePath, readPatchVersion } from '../live/patch-history';

type Live = NonNullable<ReturnType<typeof useWorkspaceData>>;
type Item = { patch: DraftPatch; revision?: number };

export function useDraftPatchNotices({ composer, current, selected }: Live) {
  const { patches, updatePatch } = composer;
  const messages = current?.conversation.id === selected ? current.messages : undefined;
  const hasMore = current?.hasMore;
  const items = useMemo(() => !patches || !messages ? [] :
    [...new Set(patches.map(mark => mark.patch))].map(patch =>
      ({ patch, revision: pendingRevision(patch, messages, hasMore) })), [messages, patches, hasMore]);
  const next = items.find(item => item.patch.notice?.state === 'retrying') ??
    items.find(item => item.revision != null);
  const { patch, revision } = next ?? {};
  const [slow, setSlow] = useState<DraftPatch>();
  useEffect(() => {
    if (!patch || revision == null || !messages) { setSlow(undefined); return; }
    const controller = new AbortController();
    const { signal } = controller;
    // Coalesce rapid receipts and check distinct quotes one at a time. The
    // trigger is the recorded sequence, never a keystroke or a new snapshot
    // of the same receipt. Compare the answer against the triggering snapshot.
    const timer = window.setTimeout(async () => {
      try {
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
        const data = await request<ReferenceUpdate>(patchReferencePath(selected, patch.origin), { signal: timeout });
        let earlier: number | undefined;
        if (hasMore && data.state === 'updated' && !messages.some(m =>
          m.fileChanges?.some(file => file.id === data.latest.patchId))) {
          const version = await readPatchVersion(selected, data.latest.patchId, timeout);
          if (version?.scope === patch.scope) earlier = Number(version.cursor.split(':')[0]);
          if (!Number.isSafeInteger(earlier)) throw new Error('Missing patch receipt');
        }
        if (!signal.aborted) updatePatch(patch, checkedPatch(patch, revision, messages, data, earlier));
      } catch {
        if (!signal.aborted) updatePatch(patch, { ...patch, checked: revision, notice: { state: 'error' } });
      }
    }, 140);
    const loading = window.setTimeout(() => setSlow(patch), 600);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      window.clearTimeout(loading);
    };
  }, [selected, patch, revision, hasMore, updatePatch]);
  return items.filter(item => item.patch.notice || (slow === item.patch && item.revision != null));
}

function span(line: ReferenceLine) {
  return String(line.number) + (line.end == null ? '' : '–' + line.end);
}
function summary({ patch, revision }: Item) {
  const { notice, origin } = patch;
  if (revision != null || !notice || notice.state === 'retrying') return '正在核对引用…';
  if (notice.state === 'error') return '引用核对失败';
  if (notice.state !== 'updated') return '无法核对引用';
  switch (notice.outcome) {
    case 'edited': return origin.position?.line?.end ? '引用范围有修改' : '引用行有修改';
    case 'deleted': return '引用文件已删除';
    case 'removed': return origin.position?.line?.end ? '选区有行被删除' : '引用行已删除';
    case 'rewritten': return '引用处已重写';
    case 'separated': return '引用范围已分开';
    case 'lineReverted': return origin.position?.line?.end ? '选区有改动被还原' : '引用改动已还原';
    case 'reverted': return '引用改动已还原';
    case 'replaced': return '引用文件已替换';
    case 'same':
      if (notice.latest.position?.line?.number !== origin.position?.line?.number) return '引用位置已移动';
  }
  return notice.renamedTo ? '引用文件已改名' : '引用文件有新改动';
}

export function DraftPatchNotice({ items, live }: { items: Item[]; live: Live }) {
  const t = useUiText(), open = useOpenDiff();
  const [selected, select] = useState<string>();
  const index = Math.max(0, items.findIndex(item => item.patch.href === selected));
  const item = items[index]!;
  const { patch, revision } = item;
  const { origin, notice } = patch;
  const checked = revision ?? patch.checked;
  const update = revision == null && notice?.state === 'updated' ? notice : undefined;
  const line = update?.latest.position?.line;
  const original = origin.position?.line;
  const name = patch.path.split('/').at(-1);
  const suffix = original ? ' · ' + span(original) : '';
  const location = patch.path + suffix;
  const destination = line
    ? t(line.end == null ? '查看第 {n} 行' : '查看第 {n}–{end} 行')
      .replace('{n}', String(line.number)).replace('{end}', String(line.end))
    : t('查看改动');
  const target = { conversation: live.selected, draftHref: patch.href, ...origin };
  const focusInput = (button: HTMLButtonElement) => {
    button.closest('.chat-composer-frame')?.querySelector<HTMLTextAreaElement>('.chat-composer-input')?.focus({ preventScroll: true });
  };
  return <div className="draft-notice draft-patch">
    <span role="status" aria-atomic="true" className="draft-patch__label">
      <span>{t(summary(item))}</span>
      <bdi title={location}>{name}</bdi>{original && <span>{suffix}</span>}
    </span>
    {items.length > 1 && <button type="button" className="draft-patch__next" title={t('下一条引用提示')} aria-label={t('下一条引用提示')}
      aria-description={(index + 1) + '/' + items.length}
      onClick={() => select(items[(index + 1) % items.length]!.patch.href)}>
      {index + 1}/{items.length}<ChevronRight size={13} aria-hidden />
    </button>}
    <button type="button" className="draft-patch__origin" title={t('原引用') + ' · ' + location}
      onClick={() => open(target)}>{t('原引用')}</button>
    {update && <button type="button" className="draft-patch__latest" onClick={() => open({ ...target, followed: update })}>
      {destination}
    </button>}
    {revision == null && notice?.state === 'error' && <button type="button" onClick={event => {
      focusInput(event.currentTarget);
      live.composer.updatePatch(patch, { ...patch, notice: { state: 'retrying' } });
    }}>{t('重试核对')}</button>}
    <button type="button" title={t('关闭引用提示，保留草稿')} aria-label={t('关闭引用提示，保留草稿')} onClick={event => {
      focusInput(event.currentTarget);
      live.composer.updatePatch(patch, { ...patch, checked, since: checked, notice: undefined });
    }}><X size={14} aria-hidden /></button>
  </div>;
}
