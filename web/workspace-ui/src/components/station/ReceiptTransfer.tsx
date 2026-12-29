import { useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import type { PeerReceipt } from '../../live/station';
import { offlineProblem, sameReceipt, type ReceiptDirection } from '../../live/station-receipts';
import { usePeerAction } from '../../live/useStation';

type Props = {
  row: PeerReceipt;
  direction: ReceiptDirection;
  active: boolean;
  disabled?: boolean;
  select: () => void;
  dismiss: () => void;
  verified: (row: PeerReceipt) => void;
};

type Phase = 'idle' | 'ready' | 'copying' | 'manual' | 'copied';

// The only two transfers are a terminal local receipt out and a proof for
// one unknown local operation in. No grant, route or write command is used.
export function ReceiptTransfer({ row, direction, active, disabled, select, dismiss, verified }: Props) {
  const t = useUiText();
  const receiving = direction === 'received';
  const { id, operationId } = row;
  const { busy, run, cancel } = usePeerAction();
  const [phase, setPhase] = useState<Phase>('idle');
  const [issue, setIssue] = useState<string>();
  const [filled, setFilled] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const focusBack = useRef(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const copyButton = useRef<HTMLButtonElement>(null);
  const hint = useId();
  const proof = useRef('');
  const generation = useRef(0);
  const copying = useRef(false);

  // Never keep a pasted or generated code on a collapsed or inactive screen.
  const clear = useCallback(() => {
    generation.current++;
    copying.current = false;
    proof.current = '';
    if (field.current) field.current.value = '';
  }, []);
  useLayoutEffect(() => {
    if (!active) {
      cancel();
      if (focusBack.current) trigger.current?.focus({ preventScroll: true });
      focusBack.current = false;
      return;
    }
    const hide = () => { clear(); cancel(); dismiss(); };
    const visibility = () => { if (document.visibilityState !== 'visible') hide(); };
    window.addEventListener('pagehide', hide);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clear();
      window.removeEventListener('pagehide', hide);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, cancel, clear, dismiss]);
  useLayoutEffect(() => {
    if (!active || (document.activeElement !== document.body && !panel.current?.contains(document.activeElement))) return;
    const focus = busy || phase === 'copied' ? closeButton : !receiving ? field
      : issue ? retry : phase === 'manual' ? field : copyButton;
    if (phase !== 'copying') focus.current?.focus({ preventScroll: true });
    if (phase === 'manual' && field.current) {
      field.current.value = proof.current;
      field.current.select();
    }
    panel.current?.closest('.station-record')?.scrollIntoView({ block: 'nearest' });
  }, [active, phase, receiving, busy, issue]);

  function close() {
    clear();
    cancel();
    focusBack.current = true;
    dismiss();
  }

  function start() {
    if (disabled || busy) return;
    setIssue(undefined);
    setPhase('idle');
    setFilled(false);
    select();
    if (!receiving || row.state === 'unknown') return;
    void run({ action: 'export_receipt', id, operationId }, value => {
      const code = typeof value?.proof === 'string' ? value.proof.trim() : '';
      if (!code || code.length > 4096) { setIssue('peer_unverified'); return; }
      proof.current = code;
      setPhase('ready');
    }, setIssue);
  }

  async function copy() {
    if (copying.current || !proof.current || phase !== 'ready') return;
    copying.current = true;
    const token = generation.current;
    setPhase('copying');
    try {
      await navigator.clipboard.writeText(proof.current);
      if (generation.current !== token) return;
      proof.current = '';
      setPhase('copied');
    } catch {
      if (generation.current === token) setPhase('manual');
    } finally {
      if (generation.current === token) copying.current = false;
    }
  }

  function submit() {
    if (disabled || busy || receiving || !active || row.state !== 'unknown' || !field.current) return;
    const code = field.current.value.trim();
    if (!code) return;
    field.current.value = '';
    setFilled(false);
    if (code.length > 4096) { setIssue('peer_invalid'); return; }
    setIssue(undefined);
    void run({ action: 'import_receipt', id, operationId, proof: code }, result => {
      if (!sameReceipt(result, id, operationId, row)) { setIssue('peer_operation_conflict'); return; }
      if (result.state === 'unknown') { setIssue('peer_receipt_unknown'); return; }
      verified(result);
    }, setIssue);
  }

  if (!active) return <button ref={trigger} type="button" disabled={disabled} className="station-proof-open"
    title={t('操作 ID') + ' ' + operationId} onClick={start}>{t(receiving ? '生成回执码' : '离线核对')}</button>;
  const done = phase === 'copied' || phase === 'manual';
  return <div ref={panel} className="station-proof station-enter" onKeyDown={event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
  }}>
    {receiving ? <>
      <p id={hint}>{t('回执码只含签名、操作结果和标识，不含消息或凭据。请私下交给发起方。')}</p>
      {phase === 'copied' && <p className="station-confirmed" role="status"><Check size={14} />{t('回执码已复制。')}</p>}
      {phase === 'manual' && <>
        <p role="status">{t('无法访问剪贴板，请手动复制下方回执码。')}</p>
        <textarea ref={field} dir="ltr" aria-label={t('回执码')} readOnly rows={2} autoComplete="off"
          spellCheck={false} onClick={event => event.currentTarget.select()} />
      </>}
    </> : <>
      <p id={hint}>{t('在接收设备的「设备连接 → 操作回执 → 已收到」中，按上方操作 ID 生成回执码。')}</p>
      <textarea ref={field} dir="ltr" aria-label={t('回执码')} aria-describedby={hint} aria-invalid={!!issue || undefined}
        placeholder={t('粘贴回执码')} rows={2} autoComplete="off" autoCapitalize="off" autoCorrect="off"
        spellCheck={false} readOnly={!!busy} onChange={event => {
          setFilled(!!event.currentTarget.value.trim());
          setIssue(undefined);
        }} onKeyDown={event => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (!event.repeat) submit();
          }
        }} />
      <small>{t('只更新本机记录，不会重发操作或恢复授权。')}</small>
    </>}
    {issue && <p className="station-problem" role="alert">{t(offlineProblem(receiving ? 'export' : 'import', issue))}</p>}
    <div className="station-proof-actions">
      {busy && <span role="status"><RefreshCw size={14} className="station-spin" />{t(receiving ? '正在生成…' : '正在核对…')}</span>}
      <button type="button" ref={closeButton} onClick={close}>{t(done ? '完成' : '取消')}</button>
      {!done && !busy && (receiving
        ? issue ? <button type="button" ref={retry} onClick={start}>{t('重试')}</button>
          : <button ref={copyButton} type="button" className="station-proof-go" onClick={copy} disabled={phase !== 'ready'}>
            <Copy size={14} />{t('复制回执码')}</button>
        : <button type="button" className="station-proof-go" onClick={submit} disabled={!filled}>{t('核对回执')}</button>)}
    </div>
  </div>;
}
