import type { RemoteApproval } from './call-details';
import { createContext, useCallback, useContext, useLayoutEffect, useRef } from 'react';

export type CallTarget = {
  conversationId: string;
  taskId?: string;
  callId?: string;
  runId?: string;
  callIds?: readonly string[];
  agentId?: string;
  tool?: string;
  attention?: boolean;
};
export type ComparisonTarget = { conversationId: string };
export type TaskTarget = {
  conversationId: string;
  runId?: string;
  taskId?: string;
  approval?: Pick<RemoteApproval, 'id' | 'state'>;
};
export type EvidenceTarget = { conversationId: string; deliveryId: string };

export type ReviewRoute =
  | { kind: 'search'; query: string }
  | { kind: 'comparison'; target?: ComparisonTarget }
  | { kind: 'tasks'; target?: TaskTarget }
  | { kind: 'calls'; target: CallTarget }
  | { kind: 'evidence'; target: EvidenceTarget };

export const MessageNavigation = createContext<((conversationId: string, messageId: string) => void) | null>(null);
export const ReviewNavigation = createContext<(route: ReviewRoute) => void>(() => {});
export const ReviewPage = createContext<{
  active: boolean;
  registerBack?: (back: () => void) => () => void;
}>({ active: false });

export function useWorkSearch() {
  const open = useContext(ReviewNavigation);
  return useCallback((query = '') => open({ kind: 'search', query }), [open]);
}

export function useOpenComparison() {
  const open = useContext(ReviewNavigation);
  return useCallback((target?: ComparisonTarget) => open({ kind: 'comparison', target }), [open]);
}

export function useOpenTasks() {
  const open = useContext(ReviewNavigation);
  return useCallback((target?: TaskTarget) => open({ kind: 'tasks', target }), [open]);
}

export function useOpenCall() {
  const open = useContext(ReviewNavigation);
  return useCallback((target: CallTarget) => open({ kind: 'calls', target }), [open]);
}

export function useOpenEvidence() {
  const open = useContext(ReviewNavigation);
  return useCallback((target: EvidenceTarget) => open({ kind: 'evidence', target }), [open]);
}

export function useReviewActive() {
  return useContext(ReviewPage).active;
}

// A narrow list/detail layout can consume Back before leaving its parent page.
export function useReviewBack(onBack: (() => void) | undefined) {
  const { active, registerBack } = useContext(ReviewPage);
  const handler = useRef(onBack);
  useLayoutEffect(() => { handler.current = onBack; });
  const enabled = active && !!onBack;
  useLayoutEffect(() => {
    if (enabled && registerBack) return registerBack(() => handler.current?.());
  }, [enabled, registerBack]);
}
