import { useCallback, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { motion, useReducedMotionConfig } from 'framer-motion';
import { ChartNoAxesCombined, ChevronLeft, ClipboardList, FileClock, ListTree, Search, X } from 'lucide-react';
import { useUiText } from '../live/interfaceText';
import { useOpenComparison, useWorkSearch, ReviewNavigation, ReviewPage, type ReviewRoute } from '../live/review-navigation';
import { AsyncPanel } from './AsyncPanel';
import { useModalFocus } from './WorkPanel';
import { RoppoButton, ROPPO_SPRING_GLIDE } from './ui/RoppoPrimitives';
import './assistant-work.css';
import './workspace-review.css';

type Entry = { id: number; route: ReviewRoute; opener?: HTMLElement };
type Render = (route: ReviewRoute, close: () => void) => ReactNode;
const pages = {
  search: { icon: Search, title: '查找工作记录' },
  comparison: { icon: ChartNoAxesCombined, title: '运行对比' },
  tasks: { icon: ClipboardList, title: '任务中心' },
  calls: { icon: ListTree, title: '执行详情' },
  evidence: { icon: FileClock, title: '成果来源' },
};

// One native dialog for the whole path, including jumps between conversations.
// Keep the originating list mounted so Back returns to its filter and scroll.
export function WorkspaceReview({ children, selected, renderPage }: {
  children: ReactNode; selected?: string; renderPage: Render;
}) {
  const [trail, setTrail] = useState<Entry[]>([]);
  const sequence = useRef(0);
  const open = useCallback((route: ReviewRoute, source?: HTMLElement) => {
    const opener = source ?? (document.activeElement instanceof HTMLElement ? document.activeElement : undefined);
    const entry = { id: ++sequence.current, route, opener };
    // Bound history on repeated journeys between task, call and delivery.
    setTrail(previous => [...previous.slice(-5), entry]);
  }, []);
  const close = useCallback(() => setTrail([]), []);
  const pop = useCallback(() => setTrail(previous => previous.slice(0, -1)), []);
  useLayoutEffect(() => { close(); }, [selected, close]);
  return <ReviewNavigation.Provider value={open}>
    {children}
    {trail.length > 0 && <ReviewWindow trail={trail} pop={pop} close={close} renderPage={renderPage} />}
  </ReviewNavigation.Provider>;
}

function ReviewWindow({ trail, close, pop, renderPage }: {
  trail: Entry[]; close: () => void; pop: () => void; renderPage: Render;
}) {
  const t = useUiText();
  const dialog = useModalFocus(trail[0].opener);
  const compare = useOpenComparison();
  const search = useWorkSearch();
  const titleId = useId();
  const reduced = useReducedMotionConfig();
  const current = trail[trail.length - 1];
  // Keep these controls mounted so the original button is still available on Back.
  const taskTools = current.route.kind === 'tasks' ? undefined : { display: 'none' };
  const previous = useRef(current);
  const backButton = useRef<() => void>();
  const [hasBack, setHasBack] = useState(false);
  const [closing, setClosing] = useState(false);
  const registerBack = useCallback((handler: () => void) => {
    backButton.current = handler;
    setHasBack(true);
    return () => {
      if (backButton.current !== handler) return;
      backButton.current = undefined;
      setHasBack(false);
    };
  }, []);
  const dismiss = () => reduced ? close() : setClosing(true);
  const back = () => {
    if (closing) return;
    if (backButton.current) backButton.current();
    else if (trail.length > 1) pop();
    else dismiss();
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const { title, icon: Icon } = pages[current.route.kind];
  useLayoutEffect(() => {
    const last = previous.current;
    previous.current = current;
    if (last.id === current.id) return;
    const opener = last.id > current.id && last.opener;
    if (opener && opener.isConnected && opener.getClientRects().length) opener.focus({ preventScroll: true });
    else heading.current?.focus({ preventScroll: true });
    const content = dialog.current?.querySelector<HTMLElement>('.review-page:not([hidden])');
    if (!reduced) content?.animate(
      [{ transform: 'translateX(' + (last.id > current.id ? '-12' : '12') + 'px)', opacity: .4 }, { transform: 'none', opacity: 1 }],
      { duration: 180, easing: 'cubic-bezier(.22,.76,.22,1)' },
    );
  }, [current, dialog, reduced]);

  const startedOnBackdrop = useRef(false);
  return <dialog className="work-dialog review-window" aria-modal="true" ref={dialog} aria-labelledby={titleId}
    data-reduced={!!reduced}
    onCancel={e => { if (e.target === e.currentTarget) { e.preventDefault(); back(); } }}
    onClose={e => { if (e.target === e.currentTarget && !e.currentTarget.open) close(); }}
    onKeyDown={e => {
      e.stopPropagation();
      // Repeated native close requests can be non-cancelable. Consume a real
      // Escape here, leaving platform back gestures to the dialog cancel event.
      if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing ||
          !(e.target instanceof Element) || e.target.closest('dialog') !== e.currentTarget) return;
      e.preventDefault();
      if (!e.repeat) back();
    }}>
    <motion.div className="work-backdrop" initial={reduced ? false : { opacity: 0 }}
      animate={closing ? 'closed' : 'open'} variants={{ open: { opacity: 1 }, closed: { opacity: 0, pointerEvents: 'none' } }}
      transition={{ duration: .15 }} onAnimationComplete={state => { if (state === 'closed') close(); }}
      onPointerDown={e => { startedOnBackdrop.current = e.target === e.currentTarget; }}
      onClick={e => { if (startedOnBackdrop.current && e.target === e.currentTarget) dismiss(); }}>
      <motion.div className="work-surface" initial={reduced ? false : { y: 12, scale: .976 }}
        animate={closing ? { y: 6, scale: .99 } : { y: 0, scale: 1 }}
        transition={closing ? { duration: .15 } : ROPPO_SPRING_GLIDE}>
        <header className="work-header review-header">
          <div className="work-identity">
            {hasBack || trail.length > 1
              ? <RoppoButton size="icon" variant="ghost" title={t('返回')} icon={<ChevronLeft size={19} />} onClick={back} />
              : <Icon size={18} aria-hidden />}
            <h2 ref={heading} id={titleId} tabIndex={-1}>{t(title)}</h2>
          </div>
          <div className="work-tools">
            <RoppoButton size="icon" variant="ghost" style={taskTools}
              title={t('查找工作记录')} icon={<Search size={16} />} onClick={event => search('', event.currentTarget)} />
            <button type="button" className="review-compare" style={taskTools}
              title={t('运行对比')} onClick={event => compare(undefined, event.currentTarget)}>
              <ChartNoAxesCombined size={16} aria-hidden /><span>{t('运行对比')}</span>
            </button>
            <RoppoButton size="icon" variant="ghost" title={t('关闭')} icon={<X size={18} />} onClick={dismiss} />
          </div>
        </header>
        {trail.map(page => {
          const active = page === current;
          return <ReviewPage.Provider key={page.id} value={{ active, registerBack }}>
            <div className="review-page" data-view={page.route.kind} hidden={!active}>
              <AsyncPanel>{renderPage(page.route, close)}</AsyncPanel>
            </div>
          </ReviewPage.Provider>;
        })}
      </motion.div>
    </motion.div>
  </dialog>;
}
