import { useEffect, useRef, useState } from 'react';
import { useUiText } from '../../live/interfaceText';
import { AlertCircle, Check, Copy } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';

export function CopyButton({
  value,
  label,
  className = 'copy-button',
}: {
  value: string;
  label?: string;
  className?: string;
}) {
  const t = useUiText();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number>();
  const attempt = useRef(0);

  useEffect(() => () => {
    attempt.current += 1;
    window.clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    const current = ++attempt.current;
    let result: 'copied' | 'failed';
    try {
      await navigator.clipboard.writeText(value);
      result = 'copied';
    } catch {
      result = 'failed';
    }
    if (attempt.current !== current) return;
    window.clearTimeout(timer.current);
    setState(result);
    timer.current = window.setTimeout(() => setState('idle'), 1800);
  };

  const caption = state === 'copied' ? t('已复制') : state === 'failed' ? t('复制失败') : label ?? t('复制');
  const Icon = state === 'copied' ? Check : state === 'failed' ? AlertCircle : Copy;
  return (
    <button
      type="button"
      className={className}
      data-state={state}
      aria-label={caption}
      title={caption}
      onClick={() => void copy()}
    >
      <Icon size={13} aria-hidden="true" />
    </button>
  );
}
