import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { useUiText } from '../live/interfaceText';
import { selectEndpoint, selectedLines, type LinePoint, type Selection } from '../live/patch-range';
import type { PatchLine } from '../live/patch-view';

function pointAt(button: Element | null): LinePoint | undefined {
  const hunk = button?.closest<HTMLElement>('[data-hunk]');
  if (!hunk || !(button instanceof HTMLButtonElement)) return;
  const side = button.dataset.side;
  if (side !== 'old' && side !== 'next') return;
  return { hunk: Number(hunk.dataset.hunk), side, number: Number(button.dataset.line) };
}

export function findNumber(root: Element | null, { hunk, side, number }: LinePoint) {
  return root?.querySelector<HTMLButtonElement>('[data-hunk="'+hunk+'"] [data-side="'+side+'"][data-line="'+number+'"]');
}

type DraftUpdate = { apply: () => void; single: boolean };
type Drag = { pointer: number; x: number; y: number; start: LinePoint; moved?: boolean; frame?: number };

export function usePatchSelection(root: RefObject<HTMLDivElement>, count: (point: LinePoint) => number,
  focus: (point: LinePoint) => boolean, quote: (index: number, line: PatchLine) => void, cited?: PatchLine, update?: DraftUpdate) {
  const [selection, set] = useState<Selection>();
  const drag = useRef<Drag>();
  const suppress = useRef(false);
  const span = selectedLines(selection);
  const pick = (point: LinePoint, start = selection?.start) => set(selectEndpoint(start, point, count(point)));
  const confirm = () => {
    if (!selection?.start || !span?.end) return;
    set(undefined);
    quote(selection.start.hunk, span);
  };
  const cancel = () => {
    const start = selection?.start;
    if (drag.current) suppress.current = true;
    drag.current = undefined;
    set(undefined);
    if (!start || !focus(start)) requestAnimationFrame(() => root.current?.querySelector<HTMLButtonElement>('[data-start-range]')?.focus());
  };
  function onKeyDownCapture(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape' && selection) {
      event.stopPropagation(); event.preventDefault(); cancel(); return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey || !(event.target instanceof HTMLButtonElement)) return;
    const point = pointAt(event.target);
    if (!point) return;
    if (event.shiftKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
      event.stopPropagation(); event.preventDefault();
      const next = { ...point, number: point.number + (event.key === 'ArrowUp' ? -1 : 1) };
      // Use side-specific numbers, not adjacent DOM rows. In a unified view
      // a deletion can sit between consecutive lines on the updated side.
      if (focus(next)) pick(next, selection?.start ?? point);
    } else if (event.key === 'Enter' && selection?.last && point.hunk === selection.start?.hunk &&
      point.side === selection.start.side && point.number === selection.last) {
      event.stopPropagation(); event.preventDefault(); confirm();
    }
  }
  function onPointerDown(event: PointerEvent<HTMLDivElement>) {
    suppress.current = false;
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.ctrlKey || event.metaKey || event.altKey) return;
    if (!(event.target instanceof HTMLButtonElement)) return;
    const start = pointAt(event.target);
    if (!start) return;
    const active = document.activeElement;
    if (event.shiftKey && root.current?.contains(active)) {
      const prior = selection?.start ?? pointAt(active);
      if (prior) { suppress.current = true; pick(start, prior); return; }
    }
    event.target.setPointerCapture(event.pointerId);
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, start };
  }
  function hover(d: Drag, x: number, y: number): Selection {
    const over = document.elementFromPoint(x, y);
    const cell = over?.closest('.rp-patch__cell');
    const point = over && root.current?.contains(over) && (pointAt(over) ??
      pointAt(cell?.querySelector('[data-side="'+d.start.side+'"]') ?? cell?.querySelector('[data-side]') ?? null));
    const next: Selection = point ? selectEndpoint(d.start, point, count(point))
      : { start: d.start, issue: 'hunk' };
    set(old => old?.start === next.start && old?.last === next.last && old?.issue === next.issue ? old : next);
    return next;
  }
  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    const { clientX: x, clientY: y } = event;
    if (!d.moved && Math.hypot(x - d.x, y - d.y) < 6) return;
    d.moved = true;
    if (d.frame) cancelAnimationFrame(d.frame);
    // Only a mouse drag started on a number can scroll the inspector here.
    // Touch keeps its native pan gesture, including over the number gutter.
    const panel = root.current?.closest<HTMLElement>('[role="tabpanel"]');
    const bar = root.current?.querySelector('.rp-patch__range');
    if (hover(d, x, y).issue || !panel || !bar) return;
    const step = y > panel.getBoundingClientRect().bottom - 36 ? 8 : y < bar.getBoundingClientRect().bottom + 36 ? -8 : 0;
    if (!step) return;
    const scroll = () => {
      if (drag.current !== d || !root.current) return;
      const before = panel.scrollTop;
      panel.scrollTop += step;
      if (panel.scrollTop === before) return;
      if (hover(d, x, y).issue) {
        panel.scrollTop = before;
        hover(d, x, y);
      } else d.frame = requestAnimationFrame(scroll);
    };
    d.frame = requestAnimationFrame(scroll);
  }
  function finish(event: PointerEvent<HTMLDivElement>) {
    const d = drag.current;
    if (!d || d.pointer !== event.pointerId) return;
    drag.current = undefined;
    if (!d.moved) return;
    suppress.current = true;
    if (event.type !== 'pointerup') { set(undefined); return; }
    const { last } = hover(d, event.clientX, event.clientY);
    if (last) findNumber(root.current, { ...d.start, number: last })?.focus({ preventScroll: true });
  }
  function onClickCapture(event: MouseEvent<HTMLDivElement>) {
    if (suppress.current && event.detail) {
      suppress.current = false; event.preventDefault(); event.stopPropagation();
    }
  }
  return {
    selection, span,
    select: (hunk: number, line: PatchLine) => selection ? pick({ hunk, ...line }) : quote(hunk, line),
    reset: () => set(undefined),
    bar: <RangeBar selection={selection} span={span} cited={cited} update={update} begin={() => set({})} cancel={cancel} confirm={confirm} />,
    handlers: { onPointerDown, onPointerMove, onPointerUp: finish, onPointerCancel: finish,
      onLostPointerCapture: finish, onClickCapture, onKeyDownCapture },
  };
}

function RangeBar({ selection, span, cited, update, begin, cancel, confirm }: {
  selection?: Selection; span?: PatchLine; cited?: PatchLine; update?: DraftUpdate; begin: () => void; cancel: () => void; confirm: () => void;
}) {
  const t = useUiText();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = ref.current, parent = bar?.parentElement;
    if (!bar || !parent) return;
    const panel = bar.closest('[role="tabpanel"]');
    if (panel) bar.style.setProperty('--patch-inset', getComputedStyle(panel).paddingTop);
    const measure = () => parent.style.setProperty('--patch-range-height', bar.offsetHeight + 'px');
    const observer = new ResizeObserver(measure);
    measure(); observer.observe(bar);
    return () => {
      observer.disconnect();
      parent.style.removeProperty('--patch-range-height');
    };
  }, []);
  const label = (line: PatchLine) => t(line.side === 'old' ? '原文第 {n}–{end} 行' : '改后第 {n}–{end} 行')
    .replace('{n}', String(line.number)).replace('{end}', String(line.end));
  const old = span?.side === 'old';
  const status = selection?.issue === 'hunk' ? t('请在同一处改动内选择。')
    : selection?.issue === 'side' ? t(old ? '请选择原文行号。' : '请选择改后行号。')
    : selection?.issue === 'single' ? t('这一侧只有一行，请选其他行号。')
    : selection?.issue === 'incomplete' ? t('此处记录不完整，无法选择多行。')
    : !span ? t('选择起始行号 · 左原文，右改后')
    : span.end ? label(span)
    : t(old ? '原文 {n} · 选择结束行号' : '改后 {n} · 选择结束行号').replace('{n}', String(span.number));
  return <div className="rp-patch__range" ref={ref} data-active={!!selection || undefined}>
    {!selection ? <>
      {update
        ? <button type="button" className="rp-patch__quote-selection" onClick={update.apply}
            title={t('仅替换草稿中的这条引用，不会发送消息')}>{t('更新草稿引用')}</button>
        : <span>{cited?.end ? label(cited) : t('点行号添加批注')}
            <span className="rp-patch__drag-hint"> · {t('拖动行号多选')}</span></span>}
      {!update?.single && <button type="button" data-start-range="" onClick={begin}
        title={t('拖动行号，或用 Shift + ↑ / ↓ 选择多行')}>{t('选择多行')}</button>}
    </> : <>
      <span role="status">{status}</span>
      <button type="button" onClick={cancel} aria-label={t('取消选择')}>{t('取消')}</button>
      {!!span?.end && <button type="button" className="rp-patch__quote-selection" onClick={confirm}
        title={t('引用所选行到输入框')} aria-label={t('批注所选行')}>{t('批注')}</button>}
    </>}
  </div>;
}
