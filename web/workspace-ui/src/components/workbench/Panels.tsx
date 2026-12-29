import React, { lazy, Suspense, useState } from 'react';
import { useWorkspaceData } from '../../live/WorkspaceData';
import { preferences } from '../../live/api';
import { ResizeHandle, useLabels } from './controls';
import './workbench.css';

const Files = lazy(() => import('./Files'));
const Terminal = lazy(() => import('./Terminal'));
export type Insert = (text: string) => void;
export type OpenFile = { path: string; thread: string; token: string; line?: number; endLine?: number };
export type Dock = { onMove?: () => void; onDismiss?: () => void };

function Panel({ children }: { children: (thread: string) => React.ReactNode }) {
  const live = useWorkspaceData();
  const t = useLabels();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="wb">
      {!live?.selected ? (
        <div className="wb-empty">
          {t('当前还没有会话工作区', 'No conversation workspace yet')}
          <button
            className="wb-primary"
            disabled={pending || !live}
            onClick={() => {
              setPending(true);
              live
                ?.ensureThread()
                .catch((e) => setError(e.message))
                .finally(() => setPending(false));
            }}
          >
            {t('创建会话', 'Create conversation')}
          </button>
          {error}
        </div>
      ) : (
        <Suspense fallback={<div className="wb-empty">{t('正在打开…', 'Opening…')}</div>}>
          <React.Fragment key={live.selected}>{children(live.selected)}</React.Fragment>
        </Suspense>
      )}
    </div>
  );
}

export function FilePanel(props: { initial?: OpenFile; quick?: string; insert: Insert }) {
  return <Panel>{(thread) => <Files thread={thread} {...props} />}</Panel>;
}
export function TerminalPanel(props: Dock & { insert: Insert }) {
  return <Panel>{(thread) => <Terminal thread={thread} {...props} />}</Panel>;
}
export function BottomTerminal(props: Required<Dock> & { insert: Insert }) {
  const t = useLabels();
  const [height, setHeight] = useState(() => Number(preferences.read('terminal-height', 276)) || 276);
  const change = (value: number) => {
    const next = Math.round(Math.max(140, Math.min(innerHeight * 0.68, value)));
    setHeight(next);
    preferences.write('terminal-height', next);
  };
  return (
    <section className="wb-bottom" style={{ height }} aria-label={t('底部终端', 'Bottom terminal')}>
      <ResizeHandle label={t('调整终端高度', 'Resize terminal')} vertical value={height} change={change} />
      <TerminalPanel {...props} />
    </section>
  );
}
