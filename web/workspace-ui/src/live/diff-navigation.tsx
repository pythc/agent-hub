import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';

import type { ReferenceUpdate } from '../../../../src/patch-reference.ts';
import type { PatchPosition } from './patch-view';

export type DiffTarget = {
  net?: boolean; position?: PatchPosition; conversation?: string; patchId?: string; runId?: string; path?: string;
  followed?: Extract<ReferenceUpdate, { state: 'updated' }>; draftHref?: string;
};
const Navigation = createContext<{
  target?: DiffTarget & { key: number };
  open: (target?: DiffTarget) => void;
}>({ open: () => undefined });

export function DiffNavigationProvider({ conversation, openTab, children }: {
  conversation?: string;
  openTab: (tab: 'diff') => void;
  children: ReactNode;
}) {
  const [target, setTarget] = useState<DiffTarget & { key: number }>();
  const sequence = useRef(0);
  useEffect(() => { setTarget(old => old?.conversation === conversation ? old : undefined); }, [conversation]);
  const open = useCallback((next: DiffTarget = {}) => {
    if (next.conversation && next.conversation !== conversation) return;
    setTarget({ ...next, conversation, key: ++sequence.current });
    openTab('diff');
  }, [conversation, openTab]);
  return <Navigation.Provider value={{ open, target: target?.conversation === conversation ? target : undefined }}>
    {children}
  </Navigation.Provider>;
}
export const useOpenDiff = () => useContext(Navigation).open;
export const useDiffTarget = () => useContext(Navigation).target;
