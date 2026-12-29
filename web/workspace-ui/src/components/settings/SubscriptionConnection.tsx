import { useCallback, useState } from 'react';
import { Check, CircleCheck } from 'lucide-react';
import { RoppoCheckbox } from '../ui/RoppoPrimitives';
import { BrandMark } from './BrandMark';
import type { ModelDefinition } from './ModelConnectionEditor';
import { SettingsButton, SettingsField, SettingsNotice, SettingsSelect } from './SettingsControls';
import { SubscriptionModelField } from './SubscriptionModelField';
import { type ConfigurationView, useSettingsResource } from './settings-data';
import { useSubscriptionLogin } from './useSubscriptionLogin';

interface Account { id: string; email?: string; signedIn: boolean; updatedAt?: number }
type Props = { config: ConfigurationView; save: (connection: ModelDefinition) => void; busy: boolean };

// An email is a display group only. Each grant retains its own account, owner and model binding.
function LoginChoices({ accounts, selected, choose }: {
  accounts: Account[]; selected: string; choose: (id: string) => void;
}) {
  const groups = new Map<string, Account[]>();
  accounts.forEach((account, index) => {
    const label = account.email?.trim().toLowerCase() || 'ChatGPT 账号 ' + (index + 1);
    const group = groups.get(label) ?? [];
    group.push(account);
    groups.set(label, group);
  });
  return <div className="subscription-choices">
    {Array.from(groups, ([email, records]) => {
      const primary = records.find(record => record.id === selected) ?? records[0];
      return <div key={email}>
        <button type="button" aria-pressed={primary.id === selected} onClick={() => choose(primary.id)}>
          <span>{primary.email || email}</span>
          {primary.id === selected && <Check size={15} aria-label="当前使用" />}
        </button>
        {records.length > 1 && <details>
          <summary className="settings-drawer-note">其他登录记录</summary>
          {records.map((record, index) => record !== primary && <button key={record.id} type="button" onClick={() => choose(record.id)}>
            {record.updatedAt ? '更新于 ' + new Date(record.updatedAt).toLocaleString('zh-CN', {hour12: false}) : '登录记录 ' + (index + 1)}
          </button>)}
        </details>}
      </div>;
    })}
  </div>;
}

function SubscriptionForm({ account, config, save, busy, reauthenticate }: Props & {
  account: string; reauthenticate: () => void;
}) {
  const [actor, setActor] = useState('');
  const [model, setModel] = useState('');
  const [background, setBackground] = useState(false);
  const owners = config.subscriptionOwners;
  const owner = owners.defaultOwner ?? owners.choices.find(choice => JSON.stringify([choice.source, choice.actor]) === actor);
  const ready = !busy && owner && background && !!model.trim();
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (ready && owner) save({
      kind: 'subscription', account, owner: { source: owner.source, actor: owner.actor }, model: model.trim(), backgroundAuthorized: true,
    });
  }}>
    {!owners.defaultOwner && (owners.choices.length ? <SettingsField label="允许的会话身份">
      <SettingsSelect ariaLabel="允许的会话身份" value={actor}
        options={[{ value: '', label: '请选择身份' }, ...owners.choices.map(choice => ({ value: JSON.stringify([choice.source, choice.actor]), label: choice.label }))]}
        onChange={value => { setActor(value); setBackground(false); }} disabled={busy} />
    </SettingsField> : <SettingsNotice error="请先在连接器中添加允许使用订阅的会话身份。" />)}
    <SubscriptionModelField account={account} value={model} onChange={setModel} disabled={busy} reauthenticate={reauthenticate} />
    <div className="subscription-actions">
      <RoppoCheckbox checked={background} onChange={setBackground} label="允许 Roppo 在后台使用此订阅" disabled={busy || !owner} />
      <SettingsButton type="submit" variant="primary" disabled={!ready}>{busy ? '正在测试…' : '测试并保存'}</SettingsButton>
    </div>
  </form>;
}

export function SubscriptionConnection(props: Props) {
  const accounts = useSettingsResource<Account[]>('/subscription/accounts');
  const [account, setAccount] = useState('');
  const [switching, setSwitching] = useState(false);
  const choose = useCallback((id: string) => {
    setAccount(id);
    setSwitching(false);
  }, []);
  const signedIn = useCallback((id: string) => {
    choose(id);
    accounts.reload();
  }, [choose, accounts.reload]);
  const login = useSubscriptionLogin(signedIn);
  const choices = (accounts.value ?? []).filter(item => item.signedIn)
    .sort((a,b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
  const selected = account ? choices.find(item => item.id === account) : choices[0];
  const busy = props.busy || login.busy;
  if (accounts.error || accounts.refreshing) return <SettingsNotice error={accounts.error} reload={accounts.reload} loading />;
  return <div className="settings-form">
    {login.attempt ? <div className="subscription-actions">
      <span role="status">{login.exchanging ? '正在验证登录…' : login.attempt.opened ? '等待 ChatGPT 授权…' : '请打开授权页完成登录'}</span>
      {!login.exchanging && <a href={login.attempt.url} target="_blank" rel="noopener noreferrer">
        {login.attempt.opened ? '重新打开授权页' : '打开授权页'}
      </a>}
      <SettingsButton variant="ghost" disabled={busy} onClick={login.cancel}>取消</SettingsButton>
    </div> : <div className="subscription-account">
      <BrandMark brand="openai" size={28} framed={false} />
      <div className="subscription-identity">
        <strong>ChatGPT {selected && !switching && <span role="status"><CircleCheck size={13} />已登录</span>}</strong>
        {selected && !switching && <span className="settings-drawer-note" title={selected.email}>{selected.email || '订阅账号'}</span>}
      </div>
      {selected && choices.length > 1
        ? <SettingsButton variant="ghost" disabled={busy} aria-expanded={switching} onClick={() => setSwitching(!switching)}>
          {switching ? '返回' : '切换账号'}
        </SettingsButton>
        : <SettingsButton variant={selected ? 'ghost' : 'primary'} disabled={busy} onClick={() => login.start()}>
          {selected ? '切换账号' : '使用 ChatGPT 登录'}
        </SettingsButton>}
    </div>}
    {!login.attempt && switching && selected && <>
      <LoginChoices accounts={choices} selected={selected.id} choose={choose} />
      <div><SettingsButton disabled={busy} onClick={() => { setSwitching(false); login.start(); }}>登录其他账号</SettingsButton></div>
    </>}
    <SettingsNotice error={login.error} />
    {selected && <div hidden={switching || !!login.attempt}>
      <SubscriptionForm {...props} key={JSON.stringify([selected.id, props.config.subscriptionOwners.defaultOwner])}
        account={selected.id} busy={busy || !!login.attempt}
        reauthenticate={() => login.start(selected.id)} />
    </div>}
  </div>;
}
