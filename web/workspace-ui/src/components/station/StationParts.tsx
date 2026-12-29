import { useMemo, useState, type ReactNode } from 'react';
import { Check, ChevronDown, ChevronLeft, Settings2, CircleAlert, Copy, Laptop, Link2, Monitor, RefreshCw } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import {
  peerMarker, peerProblem, peerScopes, type PeerDevice, type PeerOffer,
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

// One device can hold multiple independent grants. Match the short identifier
// already shown in the receipt archive. Actions always use the full grant ID.
export function GrantLabel({ id }: { id: string }) {
  const t = useUiText();
  return <span className="station-grant-label" dir="ltr" title={id}>{t('授权号 {id}').replace('{id}', id.slice(0, 8))}</span>;
}

export function PermissionSummary({ offer, agent }: { offer: PeerOffer; agent?: boolean }) {
  const t = useUiText();
  const date = useStationDate();
  return <div className="station-facts">
    <p><ScopeLine offer={offer} agent={agent} /></p>
    <p className="station-validity"><GrantLabel id={offer.id} />
      <span>{t('访问截止')} <time dateTime={new Date(offer.expiresAt).toISOString()}>{date(offer.expiresAt)}</time></span>
    </p>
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

export function StationHeader({ title, sub, back, manage, loading, refresh, peer, conversation, onEscape }: {
  onEscape?: () => void; conversation?: string;
  title: string; sub?: ReactNode; back?: () => void; manage: () => void; loading?: boolean; refresh?: () => void; peer?: PeerDevice;
}) {
  const t = useUiText();
  const [expanded, setExpanded] = useState(false);
  return <>
    <header className="station-header" onKeyDown={event => {
      if (event.key !== 'Escape' || event.nativeEvent.isComposing || (!expanded && !onEscape)) return;
      event.preventDefault();
      event.stopPropagation();
      if (expanded) setExpanded(false);
      else onEscape?.();
    }}>
      {back && <button type="button" onClick={back} aria-label={t('返回')} title={t('返回')}><ChevronLeft size={18} /></button>}
      {peer ? <button type="button" className="station-identity" aria-expanded={expanded}
        title={t('设备与权限')} onClick={() => setExpanded(!expanded)}>
        <strong><bdi>{title}</bdi>
          {conversation && peer.count > 1 && <code title={t('会话 {id}').replace('{id}', conversation)}>{conversation.slice(0, 6)}</code>}
          <ChevronDown size={13} /></strong>
        <small><span>{sub}</span> · <code>{peerMarker(peer.fingerprint)}</code></small>
      </button> : <div><h3>{title}</h3>{sub && <small>{sub}</small>}</div>}
      {refresh && <button type="button" disabled={loading} aria-label={t('刷新')} title={t('刷新')} onClick={refresh}>
        <RefreshCw size={15} className={loading ? 'station-spin' : undefined} /></button>}
      <button type="button" onClick={manage} aria-label={t('管理设备')} title={t('管理设备')}><Settings2 size={16} /></button>
    </header>
    {peer && expanded && <section className="station-identity-info clean-scroll station-enter" aria-label={t('设备与权限')}>
      {conversation
        ? <strong><bdi>{title}</bdi> · {t('会话 {id}').replace('{id}', conversation.slice(0, 6))}</strong>
        : title !== peer.name && <strong><bdi>{title}</bdi></strong>}
      <p><bdi>{peer.controller}</bdi> → <bdi>{peer.name}</bdi></p>
      <p>{t('设备指纹')} <bdi>{peer.fingerprint}</bdi></p>
      <PermissionSummary offer={peer} agent={peer.agent} />
    </section>}
  </>;
}
