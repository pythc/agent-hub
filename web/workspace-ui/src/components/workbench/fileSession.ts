import { useEffect, useState } from 'react';
import { request } from '../../live/api';

export interface DocumentFile {
  revision: string;
  text?: string;
  size: number;
  type?: string;
  writable: boolean;
  reveal: boolean;
  bom?: boolean;
  truncated?: boolean;
}
export type Draft = { revision: string; text: string; original: string; bom?: boolean };
export type FileTab = {
  path: string;
  draft?: Draft;
  preview?: boolean;
  position: { previewTop?: number; top: number; anchor: number; head: number };
  jump?: { line: number; endLine?: number };
};
export const name = (path: string) => path.split('/').at(-1) ?? '';
export const parent = (path: string) => path.split('/').slice(0, -1).join('/');
export const join = (path: string, file: string) => (path ? path + '/' + file : file);
export const ext = (path: string) => name(path).split('.').at(-1)?.toLowerCase() ?? '';
const createTab = (path: string): FileTab => ({ path, position: { top: 0, anchor: 0, head: 0 } });
type View = { tabs: FileTab[]; active: string; expanded: string[]; folder: string; tree: boolean; refresh: number };

// The host can unmount an inspector at any time. Keep view state and unsaved
// changes in this page only. Never persist workspace content to browser storage.
export class FileSession {
  private listeners = new Set<() => void>();
  private view: View = { tabs: [], active: '', expanded: [], folder: '', tree: true, refresh: 0 };
  lastQuick?: string;
  lastInitial?: string;
  get = () => this.view;
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  get dirty() {
    return this.view.tabs.some((tab) => tab.draft);
  }
  get inUse() {
    return this.listeners.size > 0;
  }
  update = (change: Partial<View>) => {
    this.view = { ...this.view, ...change };
    this.listeners.forEach((fn) => fn());
  };
  reload = () => this.update({ refresh: this.view.refresh + 1 });
  patch = (path: string, change: Partial<FileTab>) => {
    this.update({ tabs: this.view.tabs.map((tab) => (tab.path === path ? { ...tab, ...change } : tab)) });
  };
  open = (path: string, line?: number, endLine?: number) => {
    const folder = parent(path);
    const expanded = new Set(this.view.expanded);
    for (let at = folder; at; at = parent(at)) expanded.add(at);
    const tabs = this.view.tabs.slice();
    const index = tabs.findIndex((tab) => tab.path === path);
    if (index < 0) tabs.push(createTab(path));
    if (line) {
      const i = index < 0 ? tabs.length - 1 : index;
      tabs[i] = { ...tabs[i], jump: { line, endLine }, preview: false };
    }
    this.update({ tabs, active: path, folder, expanded: [...expanded] });
  };
  close = (path: string) => {
    const index = this.view.tabs.findIndex((tab) => tab.path === path);
    if (index < 0) return;
    const tabs = this.view.tabs.filter((tab) => tab.path !== path);
    const active = this.view.active === path ? (tabs[Math.min(index, tabs.length - 1)]?.path ?? '') : this.view.active;
    this.update({ tabs, active, folder: parent(active), tree: this.view.tree || !active });
  };
}

const sessions = new Map<string, FileSession>();
export function sessionFor(thread: string) {
  const session = sessions.get(thread) ?? new FileSession();
  sessions.delete(thread);
  sessions.set(thread, session);
  for (const [id, item] of sessions) {
    if (sessions.size <= 20) break;
    if (!item.dirty && !item.inUse) sessions.delete(id);
  }
  return session;
}
if (typeof window !== 'undefined')
  window.addEventListener('beforeunload', (e) => {
    if ([...sessions.values()].some((s) => s.dirty)) {
      e.preventDefault();
      e.returnValue = '';
    }
  });

// At most one outstanding request per visible resource. Revalidate immediately
// on focus, and do not issue new reads when a tab is hidden.
export function useResource<T>(url: string, refresh: number, interval = 5000, versioned = false) {
  const [state, set] = useState<{ url: string; refresh: number; value?: T; error?: string }>();
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    let timer = 0,
      pending = false,
      revision = '';
    const read = async () => {
      if (pending || document.hidden) return;
      clearTimeout(timer);
      pending = true;
      try {
        const data = await request<T & { unchanged?: boolean; revision?: string }>(
          url + (revision ? '&revision=' + revision : ''),
          { signal },
        );
        if (signal.aborted) return;
        if (!data.unchanged) {
          if (versioned) revision = data.revision ?? '';
          set({ url, refresh, value: data });
        }
      } catch (e) {
        revision = '';
        if (!signal.aborted) set({ url, refresh, error: (e as Error).message });
      } finally {
        pending = false;
        if (!signal.aborted && interval) timer = window.setTimeout(read, interval);
      }
    };
    void read();
    if (interval) {
      window.addEventListener('focus', read);
      document.addEventListener('visibilitychange', read);
    }
    return () => {
      controller.abort();
      clearTimeout(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
    };
  }, [url, refresh, interval, versioned]);
  // A manual refresh must not keep the previous response actionable.
  return state?.url === url && state.refresh === refresh ? state : undefined;
}
