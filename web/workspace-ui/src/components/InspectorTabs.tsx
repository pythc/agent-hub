import { useEffect, useLayoutEffect, useRef, type KeyboardEvent } from 'react';
import { LayoutGroup, motion, useReducedMotionConfig } from 'framer-motion';
import { Maximize2, Minimize2, Plus, X, type LucideIcon } from 'lucide-react';
import { useUiText } from '../live/interfaceText';
import type { InspectorTabId } from './RightInspector';
import './inspector-tabs.css';

type Tabs = {
  prefix: string;
  labels: Record<InspectorTabId, { label: string; Icon: LucideIcon }>;
  tabs: InspectorTabId[];
  selected: InspectorTabId;
  onActivate: (id: InspectorTabId) => void;
  onClose: (id: InspectorTabId) => void;
  onNew: () => void;
  onLaunch?: (id: 'files' | 'terminal') => void;
  maximized: boolean;
  reserveLeft?: boolean;
  onMaximize?: () => void;
};

export function InspectorTabs({ prefix, labels, tabs, selected, onActivate, onClose, onNew, onLaunch, maximized, reserveLeft, onMaximize }: Tabs) {
  const t = useUiText();
  const reduced = useReducedMotionConfig();
  const strip = useRef<HTMLDivElement>(null);
  const restoreFocus = useRef(false);

  // Moving focus alone should not open terminals, reload timelines or fetch large diffs.
  const move = (event: KeyboardEvent<HTMLButtonElement>, id: InspectorTabId) => {
    if (event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const index = tabs.indexOf(id);
    if (event.key === 'Delete' && tabs.length > 1) {
      event.preventDefault();
      close(id);
      return;
    }
    const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length :
      event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length :
      event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    strip.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  };
  const close = (id: InspectorTabId) => {
    restoreFocus.current = true;
    onClose(id);
  };

  useLayoutEffect(() => {
    const active = strip.current?.querySelector<HTMLElement>('[data-active-tab]');
    if (restoreFocus.current) active?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    restoreFocus.current = false;
    active?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: reduced ? 'instant' : 'smooth' });
  }, [selected, tabs.length, reduced]);

  useEffect(() => {
    const node = strip.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const item = node.querySelector<HTMLElement>('[role="tab"]:focus') ?? node.querySelector<HTMLElement>('[data-active-tab]');
      item?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'instant' });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const zoomLabel = t(maximized ? '还原工作台' : '放大工作台');
  return <div className="inspector-toolbar" data-reserved={reserveLeft} data-reduced={!!reduced}>
    <LayoutGroup id={prefix}>
      <motion.div layoutScroll role="tablist" aria-label={t('工作台工具')} className="inspector-tabs clean-scroll" ref={strip}>
        {tabs.map(id => {
          const meta = labels[id];
          const Icon = meta.Icon;
          const label = t(meta.label);
          const active = id === selected;
          return <div key={id} className="inspector-tab" role="presentation" data-active-tab={active || undefined}>
            {active && <motion.span className="inspector-tab-highlight" aria-hidden
              layoutId={reduced ? undefined : 'active'} transition={{ type: 'spring', stiffness: 480, damping: 34 }} />}
            <button type="button" role="tab" id={prefix + '-' + id} aria-controls={prefix + '-panel'}
              aria-keyshortcuts={tabs.length > 1 ? 'Delete' : undefined}
              aria-selected={active} tabIndex={active ? 0 : -1} onClick={() => onActivate(id)} onKeyDown={event => move(event, id)}>
              <Icon size={13} aria-hidden />{label}
            </button>
            {tabs.length > 1 && <button type="button" className="inspector-tab-close" tabIndex={-1}
              title={t('关闭标签页') + ' · ' + label} onClick={() => close(id)}>
              <X size={11} aria-hidden />
            </button>}
          </div>;
        })}
      </motion.div>
    </LayoutGroup>
    <button type="button" title={t('打开新标签页')} onClick={onNew}><Plus size={15} aria-hidden /></button>
    {onLaunch && (['files', 'terminal'] as const).map(id => {
      if (tabs.includes(id)) return null;
      const { label, Icon } = labels[id];
      return <button key={id} className="wb-launch" type="button" title={t(label)} aria-label={t(label)}
        onClick={() => onLaunch(id)}><Icon size={15} strokeWidth={1.7} aria-hidden /></button>;
    })}
    {onMaximize && <button type="button" className="wb-maximize" title={zoomLabel} aria-label={zoomLabel} onClick={onMaximize}>
      {maximized ? <Minimize2 size={14} aria-hidden /> : <Maximize2 size={14} aria-hidden />}
    </button>}
  </div>;
}
