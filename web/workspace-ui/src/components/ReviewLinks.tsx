import { lazy, useCallback, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useReducedMotionConfig } from 'framer-motion';
import { useOpenDiff } from '../live/diff-navigation';
import { useUiText } from '../live/interfaceText';
import { useWorkspaceData } from '../live/WorkspaceData';
import type { ReceiptTarget } from '../live/station';
import { MessageNavigation, type ReviewRoute } from '../live/review-navigation';
import { WorkspaceReview } from './WorkspaceReview';

const WorkSearch = lazy(() => import('./WorkSearch').then(m => ({ default: m.WorkSearch })));
const RunComparison = lazy(() => import('./RunComparison').then(m => ({ default: m.RunComparison })));
const CallViewer = lazy(() => import('./CallViewer').then(m => ({ default: m.CallViewer })));
const TaskCenter = lazy(() => import('./TaskCenter').then(m => ({ default: m.TaskCenter })));
const EvidenceViewer = lazy(() => import('./EvidenceViewer').then(m => ({ default: m.EvidenceViewer })));

type Changes = { conversationId: string; runId?: string; patchId?: string };
type Jump =
  | { kind: 'changes'; conversationId: string; runId?: string; patchId?: string }
  | { kind: 'message'; conversationId: string; messageId: string; lookedUp?: boolean };

function reveal(node: HTMLElement, reduced: boolean) {
  const pane = node.closest<HTMLElement>('[data-chat-scroll]');
  if (!pane) return;
  const height = node.offsetHeight;
  const offset = node.getBoundingClientRect().top - pane.getBoundingClientRect().top;
  const inset = Math.max(12, (pane.clientHeight - height) / 2);
  pane.scrollTo({ top: pane.scrollTop + offset - inset,
    behavior: reduced || Math.abs(offset) > pane.clientHeight * 2 ? 'instant' : 'smooth' });
  node.tabIndex = -1;
  node.focus({ preventScroll: true });
  if (!reduced) node.animate([
    { backgroundColor: 'transparent', offset: 0 },
    { backgroundColor: 'rgba(90, 157, 232, .16)', offset: .22 },
    { backgroundColor: 'transparent', offset: 1 },
  ], { duration: 1650, easing: 'ease-out' });
}

export function ReviewLinks({ children, center, select, openStation, openReceipt }: {
  children: ReactNode; center: RefObject<HTMLElement>; select: (id: string) => void;
  openReceipt: (target: ReceiptTarget) => void;
  openStation?: (peer: string, conversation: string) => void;
}) {
  const { current, selected, bots, report, locateMessage } = useWorkspaceData()!;
  const t = useUiText();
  const openDiff = useOpenDiff();
  const reduced = useReducedMotionConfig();
  const [jump, setJump] = useState<Jump>();
  const locating = useRef<Jump>();
  const showMessage = useCallback((conversationId: string, messageId: string) => {
    setJump({ kind: 'message', conversationId, messageId });
  }, []);
  useEffect(() => {
    if (jump !== locating.current || selected !== jump?.conversationId) locating.current = undefined;
    if (!jump) return;
    if (jump.conversationId !== selected) {
      setJump(undefined);
      return;
    }
    if (!current) return;
    if (jump.kind === 'changes') {
      // Let the selected conversation finish closing its compact drawer first.
      const frame = requestAnimationFrame(() => {
        openDiff({ conversation: selected, runId: jump.runId, patchId: jump.patchId });
        setJump(undefined);
      });
      return () => cancelAnimationFrame(frame);
    }
    if (locating.current === jump) return;
    const row = bots.find(item => item.id === selected)?.messages.find(message =>
      message.id === jump.messageId || message.imageShares?.some(image => image.id === jump.messageId) ||
      message.processActivity?.entries.some(entry => entry.key === jump.messageId));
    if (!row && !jump.lookedUp) {
      locating.current = jump;
      const pending = /^(approval|question|system-permission):/.test(jump.messageId);
      const lookup = pending ? Promise.resolve() : locateMessage(jump.messageId);
      void lookup.then(() => setJump(value => value === jump ? { ...jump, lookedUp: true } : value))
        .catch(() => {
          if (locating.current !== jump) return;
          setJump(value => value === jump ? undefined : value);
          report(t('未能加载原消息，请重试。'));
        });
      return;
    }

    const frame = requestAnimationFrame(() => {
      const target = row && center.current?.querySelector<HTMLElement>('[data-workspace-anchor="' + CSS.escape(row.id) + '"]');
      if (target) reveal(target, !!reduced);
      else report(t('原消息已不可用，当前展示该会话的最新内容。'));
      setJump(undefined);
    });
    return () => cancelAnimationFrame(frame);
  }, [jump, selected, current, center, bots, report, reduced, t, openDiff, locateMessage]);

  function renderPage(route: ReviewRoute, close: () => void) {
    const links = {
      onClose: close,
      onSelectConversation: (conversationId: string, messageId?: string) => {
        close();
        select(conversationId);
        setJump(messageId ? { kind: 'message', conversationId, messageId } : undefined);
      },
      onOpenChanges: (target: Changes) => {
        close();
        select(target.conversationId);
        setJump({ ...target, kind: 'changes' });
      },
    };
    switch (route.kind) {
      case 'search': return <WorkSearch query={route.query} {...links} />;
      case 'comparison': return <RunComparison target={route.target} />;
      case 'tasks': return <TaskCenter target={route.target} {...links}
        onOpenReceipt={target => { close(); openReceipt(target); }}
        onOpenStation={openStation && ((peer, conversation) => { close(); openStation(peer, conversation); })} />;
      case 'calls': return <CallViewer target={route.target} {...links} />;
      case 'evidence': return <EvidenceViewer target={route.target} {...links} />;
    }
  }
  return <MessageNavigation.Provider value={showMessage}>
    <WorkspaceReview selected={selected} renderPage={renderPage}>{children}</WorkspaceReview>
  </MessageNavigation.Provider>;
}
