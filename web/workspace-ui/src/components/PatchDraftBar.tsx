import { CodeXml, X } from 'lucide-react';
import { useLayoutEffect, useRef } from 'react';
import type { DisplayPatch } from '../live/draft-display';
import { useOpenDiff } from '../live/diff-navigation';
import { useUiText } from '../live/interfaceText';
import './patch-draft-bar.css';

export function PatchDraftBar({ items, raw, conversation, onRemove, toggle }: {
  items: DisplayPatch[]; raw: boolean; conversation: string; onRemove: (item: DisplayPatch) => void; toggle: () => void;
}) {
  const open = useOpenDiff(), t = useUiText();
  const list = useRef<HTMLDivElement>(null);
  const last = items.at(-1)?.badge;
  useLayoutEffect(() => {
    if (list.current) list.current.scrollLeft = list.current.scrollWidth;
  }, [last, conversation]);
  const title = t(raw ? '收起改动链接' : '展开改动链接');
  return <div className="patch-draft" role="group" aria-label={t('草稿中的改动引用')}>
    <div ref={list} className="patch-draft-items">
      {items.map(item => {
        const { badge, patch: { origin, path, href } } = item;
        const { position, patchId, net } = origin;
        const line = position?.line;
        const location = line ? t(line.end == null ?
          (line.side === 'old' ? '原文第 {n} 行' : '改后第 {n} 行') :
          (line.side === 'old' ? '原文第 {n}–{end} 行' : '改后第 {n}–{end} 行'))
          .replace('{n}', String(line.number)).replace('{end}', String(line.end))
          : position ? t('第 {n} 处').replace('{n}', String(position.hunk + 1)) : t('整个文件');
        const short = line
          ? (line.side === 'old' ? '−' : '+') + line.number + (line.end == null ? '' : '–' + line.end)
          : location;
        const kind = t(net ? '本轮净变化' : '补丁');
        const detail = [badge, path, location, kind, patchId.slice(0, 8)].join(' · ');
        const jump = t('定位改动引用') + ' ' + detail;
        const remove = t('移除改动引用') + ' ' + detail;
        return <span className="patch-draft-item" key={badge}>
          <button type="button" title={jump} aria-label={jump}
            onClick={() => open({ conversation, draftHref: href, ...origin })}>
            <span className="patch-draft-number">{badge}</span>
            <bdi>{path.split('/').at(-1)}</bdi>
            <span className="patch-draft-range">{net ? t('净变化') + ' · ' : ''}
              <span>{location}</span><span>{short}</span>
            </span>
          </button>
          <button type="button" aria-label={remove} title={remove} onClick={() => onRemove(item)}><X size={13} aria-hidden /></button>
        </span>;
      })}
    </div>
    <button type="button" aria-pressed={raw} aria-label={title} title={title} onClick={toggle}>
      <CodeXml size={16} aria-hidden />
    </button>
  </div>;
}
