import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode, type CSSProperties, type KeyboardEvent } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, MessageSquarePlus } from 'lucide-react';
import type { PatchHunk } from '../../../../src/worker-patch.ts';
import { useUiText } from '../live/interfaceText';
import { patchPageFor, patchPages, patchRows, type PatchCell, type PatchLine, type PatchPosition } from '../live/patch-view';
import { includesLine, type LinePoint } from '../live/patch-range';
import { findNumber, usePatchSelection } from './PatchSelection';
import './patch-body.css';

function LongLine({ value }: { value: string }) {
  const [full, setFull] = useState(false);
  const t = useUiText();
  if (full) return value.length > 16_384 ? <span className="rp-patch__wide" tabIndex={0}>{value}</span> : <>{value}</>;
  return <>{value.slice(0, 4096)}… <button type="button" className="rp-patch__more"
    onClick={() => setFull(true)}>{t('展开长行')}</button></>;
}

type Annotate = (line: PatchLine) => void;
type Translate = ReturnType<typeof useUiText>;

type Marks = { highlight?: PatchLine; selected?: PatchLine; selecting?: boolean };
const Cell = memo(function Cell({ cell, side, onLine, first, t, highlight, selected }: {
  cell?: PatchCell; side?: PatchLine['side']; onLine?: Annotate; first: boolean; t: Translate;
  highlight?: PatchLine; selected?: PatchLine['side'] | false;
}) {
  const selecting = selected !== undefined;
  if (!cell) return <span className="rp-patch__blank" aria-hidden />;
  function number(side: PatchLine['side'], n?: number) {
    if (!onLine || n == null) return <span className="rp-patch__number">{n}</span>;
    const label = t(selecting ? side === 'old' ? '选择原文第 {n} 行' : '选择改后第 {n} 行'
      : side === 'old' ? '批注原文第 {n} 行' : '批注改后第 {n} 行').replace('{n}', String(n));
    return <button type="button" className="rp-patch__number" data-side={side} data-line={n}
      aria-current={highlight?.side === side && highlight.number === n ? 'location' : undefined}
      data-quoted={highlight?.end && includesLine(highlight, side, n) || undefined}
      aria-pressed={selecting ? selected === side : undefined}
      aria-keyshortcuts="Shift+ArrowUp Shift+ArrowDown"
      aria-label={label} title={label} tabIndex={first && (side === 'old' || cell?.old == null) ? 0 : -1}
      onClick={() => onLine({ side, number: n })}>{n}</button>;
  }
  return <div className="rp-patch__cell" data-change={cell.kind}>
    {side !== 'next' && number('old', cell.old)}
    {side !== 'old' && number('next', cell.next)}
    <span className="rp-patch__sign">{cell.kind === 'add' ? '+' : cell.kind === 'remove' ? '-' : ''}</span>
    <code>{cell.code.length > 4096 ? <LongLine value={cell.code} /> : cell.code}{cell.marker && <small>{cell.marker}</small>}</code>
  </div>;
});

// One keyboard stop per visible group. Up/down keeps the same side whenever
// possible and falls back to the other side for an unpaired insertion/deletion.
function moveLine(event: KeyboardEvent<HTMLDivElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const button = event.target;
  if (!(button instanceof HTMLButtonElement) || !button.dataset.side) return;
  const row = button.closest('.rp-patch__row');
  let target: HTMLButtonElement | null | undefined;
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    const next = event.key === 'ArrowUp' ? row?.previousElementSibling : row?.nextElementSibling;
    target = next?.querySelector<HTMLButtonElement>('[data-side="'+button.dataset.side+'"]')
      ?? next?.querySelector<HTMLButtonElement>('[data-side]');
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    target = row?.querySelector<HTMLButtonElement>(event.key === 'ArrowLeft' ? '[data-side="old"]' : '[data-side="next"]');
  }
  if (target) { event.preventDefault(); target.focus(); }
}

function Lines({ rows, split, onLine, marks = {} }: {
  rows: ReturnType<typeof patchRows>['rows']; split: boolean; onLine?: Annotate; marks?: Marks;
}) {
  const t = useUiText();
  // Keep unchanged cells intact while dragging across a large page.
  const action = useRef(onLine);
  action.current = onLine;
  const annotate = useCallback((line: PatchLine) => action.current?.(line), []);
  function selected(cell?: PatchCell) {
    if (!marks.selecting) return;
    const span = marks.selected;
    const n = span && cell?.[span.side];
    return span && n != null && includesLine(span, span.side, n) ? span.side : false;
  }
  const digits = rows.reduce((max, [a, b]) => Math.max(max, a?.old ?? 0, a?.next ?? 0, b?.next ?? 0), 1);
  const gutter = Math.max(3.5, String(digits).length + .75) + 'ch';
  return <div className="rp-patch__lines" data-split={split || undefined} style={{ '--gutter': gutter } as CSSProperties}
    onKeyDown={onLine ? moveLine : undefined}>
    {rows.map(([left, right], index) => (
      <div className="rp-patch__row" key={index}>
        <Cell cell={left} side={split ? 'old' : undefined} first={!index} onLine={onLine && annotate}
          t={t} highlight={marks.highlight} selected={selected(left)} />
        {split && <Cell cell={right} side="next" first={!index && !left} onLine={onLine && annotate}
          t={t} highlight={marks.highlight} selected={selected(right)} />}
      </div>
    ))}
  </div>;
}

export function PatchExcerpt({ hunk }: { hunk: PatchHunk }) {
  return <div className="rp-patch rp-patch--excerpt"><Lines rows={patchRows(hunk, false).rows} split={false} /></div>;
}

export function PatchBody({ text, split = false, onReference, onUpdate, position }: {
  text: string;
  split?: boolean;
  position?: PatchPosition;
  onReference?: (hunk: PatchHunk, index: number, line?: PatchLine) => void;
  onUpdate?: (hunk: PatchHunk, index: number, line: PatchLine) => void;
}) {
  const t = useUiText();
  const { pages, positions, hunks, verified, summary, binary, incomplete } = useMemo(() => patchPages(text, split), [text, split]);
  const initial = useMemo(() => position ? patchPageFor(pages, position) : 0, [pages, position]);
  const [page, setPage] = useState(Math.max(0, initial));
  const current = Math.min(page, pages.length - 1);
  const ref = useRef<HTMLDivElement>(null);
  const jump = useRef<number | LinePoint>();
  const quoted = initial < 0 ? undefined : position;
  function focusLine(point: LinePoint) {
    const target = findNumber(ref.current, point);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'nearest' });
      return true;
    }
    const next = patchPageFor(pages, { hunk: point.hunk, line: point });
    if (next < 0) return false;
    jump.current = point;
    setPage(next);
    return true;
  }
  function count({ hunk, side, number }: LinePoint) {
    const block = hunks[hunk];
    if (!verified || !block) return 0;
    const start = side === 'old' ? block.oldStart : block.newStart;
    const length = (side === 'old' ? block.oldCount : block.newCount) ?? 0;
    return number >= start && number < start + length ? length : 0;
  }
  const selectable = onReference && verified && hunks.some(h => (h.oldCount ?? 0) > 1 || (h.newCount ?? 0) > 1);
  const line = quoted?.line;
  const update = onUpdate && verified && line && current === initial
    ? { apply: () => onUpdate(hunks[quoted.hunk], quoted.hunk, line), single: !selectable } : undefined;
  const ranges = usePatchSelection(ref, count, focusLine, (index, line) => onReference?.(hunks[index], index, line),
    line, update);

  useEffect(() => {
    if (!position || initial < 0) return;
    setPage(initial);
    const line = position.line;
    const selector = '[data-hunk="'+position.hunk+'"]' + (line
      ? ' [data-side="'+line.side+'"][data-line="'+line.number+'"]' : '');
    const frame = requestAnimationFrame(() => {
      const target = ref.current?.querySelector<HTMLElement>(selector);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, [position, initial, split]);
  useEffect(() => {
    if (jump.current == null) return;
    const target = typeof jump.current === 'number'
      ? ref.current?.querySelector<HTMLElement>('[data-hunk="'+jump.current+'"]') : findNumber(ref.current, jump.current);
    jump.current = undefined;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView({ block: 'start' });
  }, [current, pages]);
  const go = (n: number, index = pages[n][0]?.index) => {
    if (current === n) {
      const target = ref.current?.querySelector<HTMLElement>('[data-hunk="'+index+'"]');
      target?.focus({ preventScroll: true });
      target?.scrollIntoView({ block: 'start' });
    } else {
      jump.current = index;
      setPage(n);
    }
  };
  if (!hunks.length && !binary && !summary.length)
    return <pre className="rp-patch__plain">{text || t('没有可显示的文本改动')}</pre>;
  let extra: ReactNode = null;
  if (binary) extra = <p className="rp-patch__hint">{t('二进制文件，无法逐行对比。')}</p>;
  else if (incomplete || (onReference && !verified)) extra = <p className="rp-patch__hint" role="status">{t('部分改动未能完整解析，请核对原补丁。')}</p>;
  const pager = pages.length > 1 && <div className="rp-patch__pager">
    <button type="button" aria-label={t('上一页')} title={t('上一页')} disabled={!current}
      onClick={() => go(current - 1)}><ChevronLeft size={14} /></button>
    <span>{t('第 {n} 页').replace('{n}', String(current + 1))} / {pages.length}</span>
    <button type="button" aria-label={t('下一页')} title={t('下一页')} disabled={current === pages.length - 1}
      onClick={() => go(current + 1)}><ChevronRight size={14} /></button>
  </div>;
  return <div className="rp-patch" ref={ref} {...(selectable && ranges.handlers)}>
    {selectable || update ? ranges.bar : onReference && !!hunks.length &&
      <p className="rp-changes__line-hint">{t('点行号添加批注')}</p>}
    {!!summary.length && <pre className="rp-patch__plain">{summary.join('\n')}</pre>}
    {extra}
    {initial < 0 && <p className="rp-patch__hint" role="status">{t('未找到引用位置，已打开对应补丁。')}</p>}
    {pager}
    {pages[current].map(({ hunk, index, rows, offset }) => (
      <div key={index + '-' + offset} className="rp-patch__group" data-hunk={index} tabIndex={-1}>
        <div className="rp-patch__header" data-referenced={quoted?.hunk === index && !quoted.line || undefined}>
          <code title={hunk.header}>{offset ? t('续')+' ' : ''}{hunk.header}</code>
          {positions.length > 1 && <>
            <span className="rp-patch__counter">{index + 1}/{positions.length}</span>
            <button type="button" aria-label={t('上一处改动')} title={t('上一处改动')} disabled={!index}
              onClick={() => go(positions[index - 1], index - 1)}><ChevronUp size={14} /></button>
            <button type="button" aria-label={t('下一处改动')} title={t('下一处改动')} disabled={index === positions.length - 1}
              onClick={() => go(positions[index + 1], index + 1)}><ChevronDown size={14} /></button>
          </>}
          {onReference && <button type="button" className="rp-patch__comment" aria-label={t('引用这处改动')}
            title={t('引用这处改动到输入框')} onClick={() => { ranges.reset(); onReference(hunk, index); }}>
            <MessageSquarePlus size={14} />
          </button>}
        </div>
        <Lines rows={rows} split={split} marks={{
          highlight: quoted?.hunk === index ? quoted.line : undefined, selecting: !!ranges.selection,
          selected: ranges.selection?.start?.hunk === index ? ranges.span : undefined,
        }} onLine={onReference && (line => ranges.select(index, line))} />
      </div>
    ))}
    {pager}
  </div>;
}
