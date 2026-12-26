import { useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, Settings2, CircleAlert, Copy, Laptop, Link2, Monitor, RefreshCw } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import {
  peerChatName, peerMarker, peerProblem, peerScopes, receiptStates, type PeerConversation, type PeerDevice, type PeerOffer, type PeerReceipt,
} from '../../live/station';
import './station.css';

export function useStationDate() {
  const locale = useInterfacePreferences().language === 'en' ? 'en' : 'zh-CN';
  return useMemo(() => {
    const base = { hour: '2-digit', minute: '2-digit', hour12: false } as const;
    const date = new Intl.DateTimeFormat(locale, { ...base, month: 'short', day: 'numeric' });
    const clock = new Intl.DateTimeFormat(locale, { ...base, second: '2-digit' });
    return (at: number, short = false) => (short ? clock : date).format(at);
  }, [locale]);
}

export function PeerProblem({ code, retry }: { code?: string; retry?: () => void }) {
  const t = useUiText();
  if (!code) return null;
  return <div role="alert" className="station-problem">
    <CircleAlert size={15} aria-hidden="true" /><span>{t(peerProblem(code))}</span>
    {retry && <button type="button" onClick={retry}><RefreshCw size={13} />{t('刷新')}</button>}
  </div>;
}

export function DevicesGlyph({ ready = false }: { ready?: boolean }) {
  return <div aria-hidden="true" className="station-link" data-ready={ready || undefined}>
    <Laptop size={24} /><span>{ready ? <Check size={15} /> : <Link2 size={15} />}</span><Monitor size={22} />
  </div>;
}

export function ScopeLine({ offer, agent }: { offer: PeerOffer; agent?: boolean }) {
  const t = useUiText();
  return <>{t('{n} 个会话').replace('{n}', String(offer.count))} · {peerScopes(offer.scopes, agent).map(t).join(' · ')}</>;
}

export function PermissionSummary({ offer, agent }: { offer: PeerOffer; agent?: boolean }) {
  const t = useUiText();
  const date = useStationDate();
  return <div className="station-facts">
    <p><ScopeLine offer={offer} agent={agent} /></p>
    <p>{t('访问截止')} <time dateTime={new Date(offer.expiresAt).toISOString()}>{date(offer.expiresAt)}</time></p>
  </div>;
}

export function CopyInvitation({ value }: { value: string }) {
  const t = useUiText();
  const [copied, setCopied] = useState(false);
  const [manual, setManual] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
    } catch {
      setManual(true);
    }
  }
  return <>
    <button type="button" className="device-primary" onClick={() => void copy()}>
      {copied ? <Check size={14} /> : <Copy size={14} />}{t(copied ? '已复制配对码' : '复制配对码')}
    </button>
    <button type="button" aria-expanded={manual} onClick={() => setManual(!manual)}>{t(manual ? '隐藏配对码' : '手动复制')}</button>
    {manual && <input type="text" aria-label={t('一次性配对码')} className="station-invitation" autoFocus
      dir="ltr" readOnly autoComplete="off" value={value} onFocus={event => event.currentTarget.select()}
      onClick={event => event.currentTarget.select()} />}
  </>;
}

export function Verification({ code }: { code: string }) {
  const t = useUiText();
  return <div className="station-verify">
    <span>{t('核对两端的数字')}</span>
    <strong dir="ltr">{code}</strong>
  </div>;
}

export function ReceiptHistory({ receipts, chats }: { receipts: PeerReceipt[]; chats?: PeerConversation[] }) {
  const t = useUiText();
  const date = useStationDate();
  if (!receipts.length) return null;
  const names = new Map(chats?.map(chat => [chat.id, peerChatName(chat)]));
  return <details className="station-history">
    <summary>{t('近期操作')} · {receipts.length}</summary>
    {receipts.map(row => <div key={row.operationId} className="station-record">
      <div><bdi>{names.get(row.conversation) || row.conversation.slice(0, 8)}</bdi>
        <small>{date(row.at)} · {t(row.agent ? '助理' : '手动')} · {t(row.action === 'send' ? '发消息' : '停止任务')}</small>
        {row.issue && <small>{t(peerProblem(row.issue))}</small>}
      </div>
      <span data-issue={row.state === 'unknown' || row.state === 'rejected' || undefined}>{t(receiptStates[row.state])}</span>
    </div>)}
  </details>;
}

export function StationHeader({ title, sub, back, manage, loading, refresh, peer }: {
  title: string; sub?: ReactNode; back?: () => void; manage: () => void; loading?: boolean; refresh?: () => void; peer?: PeerDevice;
}) {
  const t = useUiText();
  const [expanded, setExpanded] = useState(false);
  return <>
    <header className="station-header">
      {back && <button type="button" onClick={back} aria-label={t('返回')} title={t('返回')}><ChevronLeft size={18} /></button>}
      {peer ? <button type="button" className="station-identity" aria-expanded={expanded}
        title={t('设备与权限')} onClick={() => setExpanded(!expanded)}>
        <strong><bdi>{title}</bdi><ChevronDown size={13} /></strong>
        <small><span>{sub}</span> · <code>{peerMarker(peer.fingerprint)}</code></small>
      </button> : <div><h3>{title}</h3>{sub && <small>{sub}</small>}</div>}
      {refresh && <button type="button" disabled={loading} aria-label={t('刷新')} title={t('刷新')} onClick={refresh}>
        <RefreshCw size={15} className={loading ? 'station-spin' : undefined} /></button>}
      <button type="button" onClick={manage} aria-label={t('管理设备')} title={t('管理设备')}><Settings2 size={16} /></button>
    </header>
    {peer && expanded && <section className="station-identity-info clean-scroll station-enter" aria-label={t('设备与权限')}>
      {title !== peer.name && <strong><bdi>{title}</bdi></strong>}
      <p><bdi>{peer.controller}</bdi> → <bdi>{peer.name}</bdi></p>
      <p>{t('设备指纹')} <bdi>{peer.fingerprint}</bdi></p>
      <PermissionSummary offer={peer} agent={peer.agent} />
    </section>}
  </>;
}
