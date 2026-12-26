import { useEffect, useState } from 'react';
import { Clock3, KeyRound, Laptop, MessageCircle, Search, ShieldCheck } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import type { PeerDevice, PeerGrant, PeerInventory, PeerOffer, PeerRoute, PeerScopes } from '../../live/station';
import { matchesPeerChat, peerChatName } from '../../live/station';
import { type usePeerAction, usePeerTime } from '../../live/useStation';
import { PeerProblem, PermissionSummary } from './StationParts';

type FormProps = { view: PeerInventory; action: ReturnType<typeof usePeerAction>; cancel: () => void };
const validName = (value: string) => !!value.trim() && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);

function Permission({ label, hint, checked, disabled, set }: {
  label: string; hint: string; checked: boolean; disabled?: boolean; set: (value: boolean) => void;
}) {
  const t = useUiText();
  return <label className="device-toggle station-permission">
    <div><strong>{t(label)}</strong><p className="device-note">{t(hint)}</p></div>
    <input type="checkbox" role="switch" aria-label={t(label)} checked={checked} disabled={disabled} onChange={e => set(e.target.checked)} />
    <span aria-hidden="true" />
  </label>;
}

function FormFooter({ busy, disabled, label, cancel, problem, notice }: {
  busy: boolean; disabled: boolean; label: string; cancel: () => void; problem?: string; notice?: string;
}) {
  const t = useUiText();
  return <div className="device-actions station-actions">
    {notice && <p className="station-notice" role="status">{t(notice)}</p>}
    <PeerProblem code={problem} />
    <span />
    <button type="button" disabled={busy} onClick={cancel}>{t('取消')}</button>
    <button className="device-primary" type="submit" disabled={busy || disabled}>{busy ? t('处理中…') : t(label)}</button>
  </div>;
}

export function GrantConversation({ view, action, cancel, done }: FormProps & {
  done: (grant: PeerGrant, invitation: string) => void;
}) {
  const t = useUiText();
  const [name, setName] = useState(view.name);
  const [query, setQuery] = useState('');
  const [ids, setIds] = useState<string[]>([]);
  const [hours, setHours] = useState(24);
  const [scopes, setScopes] = useState<PeerScopes>({ send: false, history: false, agent: false, stop: false });
  const hasDirect = view.conversations.some(chat => ids.includes(chat.id) && chat.executionMode === 'direct');
  const canSend = view.approval === 'ask' && hasDirect;
  const valid = view.network && validName(name) && ids.length && ids.length <= 20
    && ids.every(id => view.conversations.some(chat => chat.id === id)) && (!scopes.send || canSend);
  const chats = view.conversations.filter(chat => matchesPeerChat(chat, query));
  return <form className="device-editor station-enter" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    if (valid) void action.run({ action: 'invite', name: name.trim(), conversations: ids, scopes, hours },
      ({ grant, invitation }) => done(grant, invitation));
  }}>
    <fieldset disabled={!!action.busy} className="device-fields">
      <section className="device-section">
        <h3><Laptop size={16} />{t('这台设备')}</h3>
        <div className="device-group">
          <label className="device-field">{t('显示名称')}
            <input required maxLength={60} aria-invalid={!validName(name) || undefined} value={name} onChange={e => setName(e.target.value)} placeholder={t('例如，实验室电脑')} />
          </label>
          <label className="device-field">{t('授权时长')}
            <select value={hours} onChange={e => setHours(Number(e.target.value))}>
              {[[1, '1 小时'], [8, '8 小时'], [24, '1 天'], [168, '7 天'], [720, '30 天']].map(([n, label]) =>
                <option key={n} value={n}>{t(String(label))}</option>)}
            </select>
          </label>
        </div>
        {!validName(name) && <p className="station-notice">{t('设备名称不能为空或包含隐藏字符。')}</p>}
      </section>
      <section className="device-section">
        <h3><MessageCircle size={16} />{t('共享会话')}<small>{ids.length} / 20</small></h3>
        {view.conversations.length > 5 && <label className="station-search">
          <Search size={14} /><input type="search" value={query} onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
            placeholder={t('搜索会话')} aria-label={t('搜索会话')} />
        </label>}
        {!!chats.length && <div className="device-group station-chats clean-scroll">
          {chats.map(chat => <label key={chat.id}>
            <input type="checkbox" checked={ids.includes(chat.id)} disabled={ids.length >= 20 && !ids.includes(chat.id)}
              onChange={e => {
                const next = e.target.checked ? [...ids, chat.id] : ids.filter(id => id !== chat.id);
                setIds(next);
                if (scopes.send && !view.conversations.some(item => next.includes(item.id) && item.executionMode === 'direct'))
                  setScopes({ ...scopes, send: false, workspace: false });
              }} />
            <bdi>{peerChatName(chat)}</bdi>
            <code>{chat.executionMode === 'team' && t('团队') + ' · '}{chat.id.slice(0, 6)}</code>
          </label>)}
        </div>}
        {!chats.length && <p className="device-note">{t(query ? '未找到会话。' : '还没有可共享的会话，请先创建助理。')}</p>}
        <p className="device-note">{t('对方能看到所选会话的标题、任务状态和配对后的消息。审批仍在本机处理。')}</p>
      </section>
      <section className="device-section">
        <h3><ShieldCheck size={16} />{t('额外权限')}</h3>
        <div className="device-group">
          <Permission label="查看历史消息" hint="包含配对前的对话，可能有私人信息。" checked={scopes.history}
            set={history => setScopes({ ...scopes, history })} />
          <Permission label="发送消息" hint={view.approval !== 'ask' ? '请在本机把审批策略改为「请求批准」后再授权发送。'
            : hasDirect ? '对方能在普通会话中使用本机模型。远程任务不能运行命令、操作桌面或连接其他设备。' : '选择普通会话后可开启。团队会话不支持远程发送。'}
            disabled={!canSend && !scopes.send} checked={scopes.send}
            set={send => setScopes({ ...scopes, send, workspace: false })} />
          {scopes.send && <Permission label="访问工作区文件" hint="允许读取、搜索所选普通会话中的文件。每次编辑需在本机批准。"
            checked={!!scopes.workspace} set={workspace => setScopes({ ...scopes, workspace })} />}
          <Permission label="停止任务" hint="允许对方停止所选会话的当前任务。" checked={scopes.stop}
            set={stop => setScopes({ ...scopes, stop })} />
          <Permission label="允许对方助理访问" hint="对方也需主动启用。助理仅可在以上授权内操作。" checked={scopes.agent}
            set={agent => setScopes({ ...scopes, agent })} />
        </div>
      </section>
    </fieldset>
    <FormFooter busy={!!action.busy} problem={action.problem} disabled={!valid} label="生成配对码" cancel={cancel}
      notice={view.upgradeOnSend && scopes.send ? '首次接收远程任务会升级本机数据格式。旧版 Roppo 将无法直接打开，请先备份。' : undefined} />
  </form>;
}

export function ConnectStation({ view, action, cancel, done, reload }: FormProps & {
  done: (peer: PeerDevice) => void; reload: () => void;
}) {
  const t = useUiText();
  const [controller, setController] = useState(view.name);
  const [invitation, setInvitation] = useState('');
  const [offer, setOffer] = useState<PeerOffer>();
  const available = view.devices.filter(device => device.enabled && !device.checkOnly);
  const [device, setDevice] = useState(available.length ? '' : ':forward');
  const [port, setPort] = useState('');
  const [agent, setAgent] = useState(false);
  const now = usePeerTime(1000, !!offer);
  const forward = device === ':forward';
  const route: PeerRoute | undefined = forward
    ? /^\d{4,5}$/.test(port) && Number(port) >= 1024 && Number(port) <= 65535 ? { localPort: Number(port) } : undefined
    : available.some(entry => entry.id === device) ? { deviceId: device } : undefined;
  const remaining = offer ? Math.max(0, Math.ceil((Math.min(offer.connectBy, offer.expiresAt) - now) / 1000)) : 0;
  const saved = offer && view.peers.find(peer => peer.id === offer.id && peer.fingerprint === offer.fingerprint);
  const valid = offer ? saved || route && validName(controller) && remaining > 0 : !!invitation.trim() && invitation.trim().length <= 4096;
  // A response can be lost after the host recorded the claim. Look up its local record, never repeat the claim.
  useEffect(() => {
    if (offer && action.problem && !action.busy) reload();
  }, [offer, action.problem, action.busy, reload]);
  function reset() {
    setOffer(undefined);
    setInvitation('');
    setAgent(false);
    action.clear();
  }
  return <form className="device-editor station-enter" autoComplete="off" onSubmit={e => {
    e.preventDefault();
    if (!view.network || !valid) return;
    const code = invitation.trim();
    if (!offer) void action.run({ action: 'preview', invitation: code }, setOffer);
    else if (saved) { reset(); done(saved); }
    else if (route) void action.run({ action: 'pair', invitation: code, controller: controller.trim(), agent, route }, peer => {
      reset();
      done(peer);
    });
  }}>
    <fieldset disabled={!!action.busy} className="device-fields">
      {!offer ? <section className="device-section">
        <h3><KeyRound size={16} />{t('输入一次性配对码')}</h3>
        <p className="device-note">{t('在另一台电脑上打开 Roppo 的「设置 → 设备连接」，选择「共享本机会话」。')}</p>
        <div className="device-group">
          <label className="device-field">{t('配对码')}
            <input type="password" autoComplete="one-time-code" autoCapitalize="none" spellCheck={false}
              data-1p-ignore="true" data-lpignore="true" aria-invalid={invitation.trim().length > 4096 || undefined} required
              value={invitation} placeholder={t('粘贴对方生成的配对码')} onChange={e => { setInvitation(e.target.value); action.clear(); }} />
          </label>
        </div>
        {invitation.trim().length > 4096 ? <PeerProblem code="peer_invalid" /> :
          <p className="device-note">{t('先在本机查看授权范围，确认后才会联系远端。')}</p>}
      </section> : <>
        <section className="device-section station-enter">
          <h3><Laptop size={16} /><bdi>{offer.name}</bdi></h3>
          <PermissionSummary offer={offer} />
          <p className="device-note">{t('设备指纹')} <bdi>{offer.fingerprint}</bdi></p>
          {!remaining ? <PeerProblem code="peer_expired" /> :
            <p className="device-note"><Clock3 size={12} /> {t('配对码剩余')} {Math.floor(remaining / 60)}:{String(remaining % 60).padStart(2, '0')}</p>}
        </section>
        {saved ? <p className="device-note" role="status">{t('本机已记录这次配对，请查看状态，无需重复请求。')}</p> :
        <section className="device-section">
          <h3><ShieldCheck size={16} />{t('确认连接路径')}</h3>
          <div className="device-group">
            <label className="device-field">{t('本机名称')}
              <input maxLength={60} required aria-invalid={!validName(controller) || undefined} value={controller} onChange={e => setController(e.target.value)} placeholder={t('向对方显示的名称')} />
            </label>
            <label className="device-field">{t('连接方式')}
              <select value={device} onChange={e => { setDevice(e.target.value); action.clear(); }}>
                {device !== ':forward' && !available.some(item => item.id === device) && <option value="" disabled>{t('选择连接方式')}</option>}
                {available.map(item => <option key={item.id} value={item.id}>SSH · {item.label}</option>)}
                <option value=":forward">{t('已有的本机端口转发')}</option>
              </select>
            </label>
            {forward && <label className="device-field">{t('本机端口')}
              <input inputMode="numeric" maxLength={5} required value={port} placeholder="1024 – 65535" onChange={e => setPort(e.target.value.trim())} />
            </label>}
          </div>
          {!validName(controller) && <p className="station-notice">{t('设备名称不能为空或包含隐藏字符。')}</p>}
          {device && <p className="device-note">{forward
            ? t('填写已转发到对方 Roppo 端口 {port} 的本机端口。').replace('{port}', String(offer.port))
            : t('请确认 SSH 设备指向对方电脑。端口转发由本次连接处理。')}</p>}
          <p className="device-note">{t('仅需连接 Roppo 时，建议使用可信的本机端口转发。无需额外授予 SSH 命令权限。')}</p>
          {forward && port && !route && <p className="station-notice" role="status">{t('请输入 1024 至 65535 之间的整数端口。')}</p>}
        </section>}
        {!saved && offer.scopes.agent && <Permission label="允许本机助理访问" hint="关闭时仅限你手动访问。配对后需重新授权才能更改。"
          checked={agent} set={setAgent} />}
      </>}
    </fieldset>
    <FormFooter busy={!!action.busy} problem={saved ? undefined : action.problem} disabled={!view.network || !valid}
      label={saved ? '查看配对状态' : offer ? '请求配对' : '查看授权'} cancel={offer ? reset : cancel} />
  </form>;
}
