import { Component, Suspense, type ReactNode } from 'react';
import { useUiText } from '../live/interfaceText';

class PanelBoundary extends Component<{ children: ReactNode; fallback: ReactNode; onError?: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch() { this.props.onError?.(); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}

// Keep the chat and tab strip interactive if an optional chunk is unavailable
// after an update. Never refresh automatically while there may be an active draft.
export function AsyncPanel({ children, onUnavailable }: { children: ReactNode; onUnavailable?: (message: string) => void }) {
  const t = useUiText();
  const message = t('面板加载失败，请刷新页面后重试。');
  return <PanelBoundary onError={onUnavailable && (() => onUnavailable(message))}
    fallback={onUnavailable ? null : <p className="workspace-panel-notice" role="alert">{message}</p>}>
    <Suspense fallback={onUnavailable ? null : <p className="workspace-panel-notice" role="status">{t('正在加载…')}</p>}>
      {children}
    </Suspense>
  </PanelBoundary>;
}
