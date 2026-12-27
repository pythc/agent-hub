import { Component, Suspense, type ReactNode } from 'react';
import { useUiText } from '../live/interfaceText';

class PanelBoundary extends Component<{ children: ReactNode; fallback: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// Keep the chat and tab strip interactive if an optional chunk is unavailable
// after an update. Never refresh automatically while there may be an active draft.
export function AsyncPanel({ children }: { children: ReactNode }) {
  const t = useUiText();
  return <PanelBoundary fallback={
    <p className="workspace-panel-notice" role="alert">{t('面板加载失败，请刷新页面后重试。')}</p>
  }>
    <Suspense fallback={<p className="workspace-panel-notice" role="status">{t('正在加载…')}</p>}>
      {children}
    </Suspense>
  </PanelBoundary>;
}
