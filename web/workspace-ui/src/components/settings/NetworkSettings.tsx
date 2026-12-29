import {useEffect, useState} from 'react';
import {ArrowUpRight, Globe, ShieldCheck} from 'lucide-react';
import {command, request} from '../../live/api';
import {useInterfacePreferences} from '../../live/interfacePreferences';
import {SettingsButton, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSegments} from './SettingsControls';
import {useSettingsAction, useSettingsResource} from './settings-data';

type Mode = 'auto' | 'manual' | 'direct';
interface NetworkView {
  mode: Mode;
  revision: string;
  source: 'environment' | 'system' | 'manual' | 'direct' | 'none';
  issue?: 'pac_unsupported' | 'system_unavailable' | 'invalid_proxy';
  endpoint?: string;
  username?: string;
  hasPassword?: boolean;
  bypass?: string;
  http?: string;
  https?: string;
}
interface Probe { status?: number; error?: string }
interface Checks { network: NetworkView; viaProxy: boolean; metadata: Probe; keys?: Probe }

export function NetworkSettings() {
  const data = useSettingsResource<NetworkView>('/network');
  if (!data.value) return <SettingsNotice error={data.error} loading reload={data.reload}/>;
  return <NetworkEditor key={data.value.revision} initial={data.value} reload={data.reload}/>;
}

function NetworkEditor({initial, reload}: {initial: NetworkView; reload: () => void}) {
  const en = useInterfacePreferences().language === 'en';
  const L = (zh: string, english: string) => en ? english : zh;
  const action = useSettingsAction();
  const [saved, setSaved] = useState(initial);
  const [mode, setMode] = useState(initial.mode);
  const [endpoint, setEndpoint] = useState(initial.endpoint ?? '');
  const [username, setUsername] = useState(initial.username ?? '');
  const [password, setPassword] = useState('');
  const [bypass, setBypass] = useState(initial.bypass ?? '');
  const [checks, setChecks] = useState<Checks>();
  const [checking, setChecking] = useState(false);
  const manual = mode === 'manual';
  const changed = mode !== saved.mode || (manual && (endpoint !== saved.endpoint ||
    username !== saved.username || Boolean(password) || bypass !== saved.bypass));
  const keepPassword = !!saved.hasPassword && endpoint === saved.endpoint && username === saved.username && !password;
  const source = {
    environment: L('部署环境变量', 'Environment variables'), system: L('macOS 系统设置', 'macOS settings'),
    manual: L('手动配置', 'Manual'), direct: L('已关闭代理', 'Proxy disabled'), none: L('未配置代理', 'No proxy configured'),
  }[saved.source];
  const direct = L('直连', 'Direct');
  const issue = saved.issue && {
    pac_unsupported: L('暂不支持 PAC 或自动发现，请手动设置代理。', 'PAC and automatic discovery are unsupported. Set a manual proxy.'),
    system_unavailable: L('暂时无法读取系统代理。', 'System proxy settings are unavailable.'),
    invalid_proxy: L('代理地址无效，请检查配置。', 'Check the configured proxy address.'),
  }[saved.issue];

  useEffect(() => {
    if (saved.mode !== 'auto' || action.busy || changed) return;
    const controller = new AbortController();
    const timer = window.setInterval(async () => {
      if (document.hidden) return;
      try {
        const view = await request<NetworkView>('/network', {signal: controller.signal, cache: 'no-store'});
        if (controller.signal.aborted) return;
        if (view.revision !== saved.revision) {reload(); return;}
        if (JSON.stringify(view) !== JSON.stringify(saved)) {setSaved(view); setChecks(undefined);}
      } catch { /* The manual check reports connectivity failures. */ }
    }, 5000);
    return () => {controller.abort(); window.clearInterval(timer);};
  }, [saved, action.busy, changed, reload]);

  function save() {
    void action.run(async () => {
      const next = await command<NetworkView>('/network', {
        revision: saved.revision, settings: manual ? {mode, endpoint, username, password, bypass} : {mode},
        keepPassword: manual && keepPassword,
      });
      setSaved(next); setPassword(''); setChecks(undefined);
      setEndpoint(next.endpoint ?? ''); setUsername(next.username ?? ''); setBypass(next.bypass ?? '');
    });
  }
  function check() {
    void action.run(async () => {
      setChecking(true); setChecks(undefined);
      try {
        const result = await command<Checks>('/network/check', {});
        if (result.network.revision !== saved.revision) {reload(); return;}
        setSaved(result.network); setChecks(result);
      } finally { setChecking(false); }
    });
  }
  function status(row?: Probe) {
    if (!row) return checks ? L('未执行', 'Skipped') : checking ? L('检测中…', 'Checking…') : L('未检测', 'Not checked');
    if (!row.error) return L('可用', 'Available') + ' · HTTP ' + row.status;
    if (row.error === 'http') return 'HTTP ' + row.status;
    if (row.error === 'invalid') return L('响应无效', 'Invalid response');
    return row.error === 'timeout' ? L('连接超时', 'Timed out') : L('连接失败', 'Connection failed');
  }
  const modeHint = mode === 'auto'
    ? L('优先使用部署环境变量，其次跟随 macOS 系统代理。', 'Uses environment variables first, then macOS proxy settings.')
    : manual ? L('HTTP 和 HTTPS 请求使用同一代理。', 'Use one proxy for HTTP and HTTPS.')
    : L('忽略系统代理和部署环境变量。', 'Ignore system and environment proxies.');
  return <>
    <SettingsSection title={L('代理设置', 'Proxy settings')}>
      <SettingsRow title={L('连接方式', 'Connection mode')} description={modeHint}>
        <SettingsSegments<Mode> label={L('代理模式', 'Proxy mode')} disabled={action.busy} value={mode}
          choices={[['auto', L('自动', 'Auto')], ['manual', L('手动', 'Manual')], ['direct', direct]]}
          onChange={next => {setMode(next); action.clearError();}}/>
      </SettingsRow>
      {manual && <div className="settings-form network-form">
        <SettingsField label={L('代理地址', 'Proxy URL')}>
          <SettingsInput label={L('代理地址', 'Proxy URL')} value={endpoint} onChange={setEndpoint} maxLength={1024}
            disabled={action.busy} placeholder="http://proxy.example.com:8080"/>
        </SettingsField>
        <div className="network-auth">
          <SettingsField label={L('用户名（可选）', 'Username (optional)')}>
            <SettingsInput label={L('代理用户名', 'Proxy username')} value={username} onChange={setUsername} maxLength={256} disabled={action.busy}/>
          </SettingsField>
          <SettingsField label={L('密码（可选）', 'Password (optional)')}>
            <SettingsInput label={L('代理密码', 'Proxy password')} type="password" autoComplete="new-password" value={password}
              placeholder={keepPassword ? L('已保存，留空保留', 'Saved, leave blank to keep') : ''} onChange={setPassword} maxLength={2048} disabled={action.busy}/>
          </SettingsField>
        </div>
        <SettingsField label={L('直连地址（逗号分隔）', 'Bypass proxy (comma-separated)')}>
          <SettingsInput label={L('直连地址', 'Bypass proxy')} value={bypass} onChange={setBypass} maxLength={4096}
            disabled={action.busy} placeholder="*.local, 10.0.0.0/8"/>
        </SettingsField>
        <span className="settings-value">{L('代理凭据仅保存在本机，不传给工具子进程。', 'Proxy credentials stay on this host and are not passed to tool processes.')}</span>
      </div>}
      {changed && <SettingsRow title={L('有未保存的更改', 'Unsaved changes')} description={L('保存后对新请求生效。', 'Applies to new requests after saving.')}>
        <SettingsButton disabled={action.busy} variant="primary" onClick={save}>{L('保存设置', 'Save settings')}</SettingsButton>
      </SettingsRow>}
    </SettingsSection>
    <SettingsNotice error={action.error} reload={reload}/>
    <SettingsSection title={L('当前连接', 'Active connection')}>
      <SettingsRow icon={<Globe size={16}/>} title={source} description={issue ||
        (saved.http === saved.https ? saved.https ?? direct : 'HTTP · ' + (saved.http ?? direct) + '\nHTTPS · ' + (saved.https ?? direct))}/>
      <SettingsRow title={L('始终直连', 'Always direct')} description="localhost · 127.0.0.1 · ::1"/>
    </SettingsSection>
    <SettingsSection title={L('ChatGPT 登录检测', 'ChatGPT sign-in diagnostics')} actions={
      <SettingsButton disabled={action.busy || changed} onClick={check}>{checks ? L('重新检测', 'Check again') : L('检测连接', 'Check connection')}</SettingsButton>}>
      <SettingsRow icon={<ArrowUpRight size={16}/>} title={L('身份认证服务', 'Identity service')} description="auth.openai.com">
        <span className="settings-value" role="status">{status(checks?.metadata)}</span>
      </SettingsRow>
      <SettingsRow icon={<ShieldCheck size={16}/>} title={L('身份验证公钥', 'Signing keys')}>
        <span className="settings-value" role="status">{status(checks?.keys)}</span>
      </SettingsRow>
    </SettingsSection>
    <span className="settings-value">{checks && !issue && (checks.viaProxy ? L('本次通过代理检测。', 'Checked via proxy. ') : L('本次通过直连检测。', 'Checked directly. '))}
      {L('仅检查公开端点，不登录账号，也不调用模型。', 'Tests public endpoints only. No sign-in or model call.')}</span>
  </>;
}
