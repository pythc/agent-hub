import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { CheckCircle2, ChevronLeft, ChevronRight, CircleAlert, Globe, Laptop, LoaderCircle, MoveRight, Pencil, Plus, Search, Server, Trash2 } from 'lucide-react'
import type { Device, DeviceAuth, DeviceCheck, DeviceInput, DeviceView } from '../../src/device-contract.ts'
import { sshDestination } from './ssh-draft.ts'
import './device-settings.css'

type Labels = (en: string, zh: string) => string
export type DeviceEditorHeader = { title: string; back: () => void; busy: boolean }
type Draft = Omit<DeviceInput, 'port' | 'tags' | 'hostAlias' | 'username'> & {
  host: string; port: string; tags: string; original?: Device; auth: DeviceAuth; credential: string
}
const endpoint = '/api/settings/devices'
function newDraft(item?: Device): Draft {
  return {
    original: item, label: item?.label ?? '', purpose: item?.purpose ?? '', tags: item?.tags.join(', ') ?? '',
    host: item ? (item.username ? item.username + '@' : '') + item.hostAlias : '', port: item?.port?.toString() ?? '',
    directory: item && item.directory !== '~' ? item.directory : '', enabled: item?.enabled ?? false, checkOnly: item?.checkOnly ?? false,
    auth: item?.auth ?? 'key', credential: '',
  }
}
function authLabel(mode: DeviceAuth, L: Labels) {
  if (mode === 'identity') return L('Identity file', '身份文件')
  if (mode === 'keychain') return L('Mac Keychain', '本机钥匙串')
  return mode === 'onepassword' ? '1Password' : L('SSH key / agent', 'SSH 密钥或代理')
}
function keepCredential(draft: Draft) {
  const old = draft.original
  const ssh = address(draft)
  return old && ssh && draft.auth === old.auth && ssh.hostAlias === old.hostAlias && ssh.username === old.username && ssh.port === old.port
}
function authentication(draft: Draft) {
  const kind = draft.auth
  if (kind === 'identity') return { kind, path: draft.credential.trim() || undefined }
  if (kind === 'keychain') return { kind, password: draft.credential || undefined }
  if (kind === 'onepassword') return { kind, reference: draft.credential.trim() || undefined }
  return { kind }
}
function address(draft: Draft) {
  const host = sshDestination(draft.host)
  if (!host) return
  return { ...host, port: draft.port ? Number(draft.port) : undefined, directory: draft.directory.trim() || '~' }
}
function destination(item: Device) {
  const host = item.hostAlias.includes(':') ? '[' + item.hostAlias + ']' : item.hostAlias
  return (item.username ? item.username + '@' : '') + host + (item.port ? ':' + item.port : '')
}
function access(item: Pick<Device, 'checkOnly' | 'workspace'>, L: Labels) {
  if (item.checkOnly) return L('Connection checks only', '仅检查连接')
  if (!item.workspace) return L('Remote commands', '远程命令')
  if (item.workspace.shell) return L('Workspace and commands', '工作区读写与命令')
  return item.workspace.write ? L('Workspace editing', '工作区读写') : L('Read-only workspace', '只读工作区')
}

async function request<T>(L: Labels, signal: AbortSignal, data?: object, check = false): Promise<T> {
  const response = await fetch(endpoint + (check ? '/check' : ''), {
    signal, cache: 'no-store',
    ...(data && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) }),
  })
  const result = await response.json()
  if (response.ok) return result
  if (response.status === 403) throw Error(L('Manage devices in a signed-in browser on the Roppo host.', '请在运行 Roppo 的电脑上使用已登录的浏览器管理设备。'))
  if (response.status === 409) throw Error(L('Device settings changed in another window. Reload before saving.', '设备配置已在其他窗口更新，请重新读取后再保存。'))
  if (result.code === 'device_credential_required') throw Error(L('Enter a credential for this login.', '请重新填写该主机和账号对应的认证信息。'))
  if (result.code === 'device_keychain') throw Error(L('Unlock the Mac login keychain and retry.', '无法保存密码，请检查这台 Mac 的登录钥匙串是否已解锁。'))
  if (result.code === 'validation_error') {
    const key = result.issues?.[0]?.path?.at(-1)
    if (key === 'hostAlias') throw Error(L('Enter a host, SSH alias or user@host. Use the port field for a port.', '请填写主机名、IP、SSH 别名或用户@主机，端口请单独填写。'))
    if (key === 'username') throw Error(L('Check the username before @, or enter just the host.', '请检查 @ 前的用户名，或只填写主机名。'))
    if (key === 'path') throw Error(L('Use a local absolute path or ~/.ssh/key.', '请填写本机身份文件的绝对路径，或使用 ~/.ssh/ 开头的路径。'))
    if (key === 'port') throw Error(L('Use a port from 1 to 65535.', '端口范围是 1 到 65535。'))
    if (key === 'password') throw Error(L('Use a single-line password of up to 768 bytes.', '请输入单行密码，最长 768 字节。'))
    if (key === 'reference') throw Error(L('Enter a field reference such as op://Private/Server/password.', '请填写字段引用，例如 op://Private/Server/password。'))
    throw Error(L('Check the device name, tags and remote directory.', '请检查设备名称、标签和远程工作目录。'))
  }
  throw Error(result.error ?? L('Could not update devices.', '操作未完成。'))
}

function ProbeResult({ result, L }: { result: DeviceCheck; L: Labels }) {
  const messages = {
    'host-key': L('Server identity could not be verified. Check the host key with its administrator.', '无法验证服务器身份，请联系管理员核对主机密钥。'),
    identity: L('Cannot access the identity file. Check its location on this computer.', '无法读取身份文件，请检查本机文件路径。'),
    auth: L('Authentication failed. Check the username, password or SSH key.', '认证失败，请检查用户名、密码或 SSH 密钥。'),
    keychain: L('Cannot read the password. Unlock the Mac login keychain or save the password again.', '无法读取密码，请解锁这台 Mac 的登录钥匙串，或重新保存密码。'),
    onepassword: L('Check the op CLI, unlock 1Password and verify the field reference.', '无法获取密码，请检查 op 命令行、解锁 1Password 并核对字段引用。'),
    resolve: L('Host not found. Check the address or SSH alias.', '找不到主机，请检查地址或 SSH 别名。'),
    directory: L('SSH responded but could not open the directory. Check its path and permissions.', '已连接，但无法进入工作目录，请检查路径和权限。'),
    connect: L('Connection failed. Check OpenSSH, the address, port and network.', '连接失败，请检查 OpenSSH、地址、端口和网络。'),
  }
  return <p className="device-result" role="status" data-ready={result.ready}>
    {result.ready ? <CheckCircle2 size={15}/> : <CircleAlert size={15}/>}
    {result.ready ? L('SSH and directory check passed', 'SSH 登录和目录检查通过') : messages[result.reason]}
  </p>
}

function Toggle({ label, checked, disabled, onChange }: {
  label: string; checked: boolean; disabled: boolean; onChange: (next: boolean) => void
}) {
  return <label className="device-toggle">
    <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={e => onChange(e.target.checked)}/>
    <span aria-hidden="true"/>{label}
  </label>
}

function Authentication({ L, view, draft, onChange }: {
  L: Labels; view: DeviceView; draft: Draft; onChange: (mode: DeviceAuth) => void
}) {
  const group = useId()
  const options: { mode: DeviceAuth; text: string }[] = [
    { mode: 'key', text: L('SSH default', '默认 SSH') },
    { mode: 'identity', text: L('Identity file', '身份文件') },
  ]
  const keychain = view.keychain || draft.original?.auth === 'keychain'
  const vault = view.onePassword || draft.original?.auth === 'onepassword'
  const useVault = draft.auth === 'onepassword'
  if (keychain || vault) options.push({
    mode: useVault || !keychain ? 'onepassword' : 'keychain',
    text: keychain ? L('Password', '密码') : '1Password',
  })
  return <div className="device-auth">
    <div role="radiogroup" aria-label={L('Authentication', '认证方式')} className="device-methods">
      {options.map(option => <label key={option.mode}>
        <input type="radio" name={group} value={option.mode} checked={draft.auth === option.mode} onChange={() => onChange(option.mode)}/>
        <span>{option.text}</span>
      </label>)}
    </div>
    {keychain && vault && (useVault || draft.auth === 'keychain') && <button type="button"
      onClick={() => onChange(useVault ? 'keychain' : 'onepassword')}>
      {useVault ? L('Use password', '改用密码') : L('Use 1Password', '使用 1Password')}
    </button>}
  </div>
}

export function DeviceSettings({ L, embedded = false, onEditorHeader }: {
  L: Labels; embedded?: boolean; onEditorHeader?: (header?: DeviceEditorHeader) => void
}) {
  const [view, setView] = useState<DeviceView>()
  const [draft, setDraft] = useState<Draft>()
  const [advanced, setAdvanced] = useState(false)
  const [removing, setRemoving] = useState('')
  const [checks, setChecks] = useState<Record<string, DeviceCheck | undefined>>({})
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [reload, setReload] = useState(0)
  const controller = useRef<AbortController | null>(null)
  const locked = !!busy
  const editor = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const alert = useRef<HTMLDivElement>(null)
  const editing = !!draft
  const showList = useCallback(() => { setDraft(undefined); setRemoving(''); setError('') }, [])
  const editorTitle = draft && (draft.original ? L('Edit SSH connection', '编辑 SSH 连接') : L('Add SSH connection', '添加 SSH 连接'))
  useLayoutEffect(() => {
    if (!editorTitle || !onEditorHeader) return
    onEditorHeader({ title: editorTitle, back: showList, busy: locked })
    return () => onEditorHeader()
  }, [editorTitle, onEditorHeader, showList, locked])
  useEffect(() => {
    const stop = new AbortController()
    controller.current = stop
    request<DeviceView>(L, stop.signal).then(setView).catch(e => { if (!stop.signal.aborted) setError(e.message) })
    return () => stop.abort()
  }, [reload])
  useEffect(() => {
    const area = panel.current?.closest('.settings-scroll, .general-scroll')
    if (area) area.scrollTop = 0
    if (editing) editor.current?.focus({ preventScroll: true })
  }, [editing])
  useEffect(() => {
    if (error) alert.current?.scrollIntoView({ block: 'nearest' })
  }, [error])

  async function submit(operation: string, data: object, test = false, checkSaved = false) {
    const signal = controller.current?.signal
    if (!view || !signal || locked) return
    setError('')
    setBusy(operation)
    try {
      const input = { version: view.version, ...data }
      if (test) {
        const result = await request<DeviceCheck>(L, signal, input, true)
        setChecks(previous => ({ ...previous, [operation]: result }))
      } else {
        const saved = await request<DeviceView>(L, signal, input)
        setView(saved)
        const id = draft?.original?.id ?? saved.devices.find(row => !view.devices.some(device => device.id === row.id))?.id
        if (draft) setFilter('')
        showList()
        // The saved binding is authoritative. Don't send the draft password twice.
        if (id && checkSaved) {
          setChecks(previous => ({ ...previous, [id]: undefined }))
          if (saved.network) {
            setBusy(id)
            const result = await request<DeviceCheck>(L, signal, { version: saved.version, id }, true)
            setChecks(previous => ({ ...previous, [id]: result }))
          }
        }
      }
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message)
    } finally {
      if (!signal.aborted) setBusy('')
    }
  }
  function start(item?: Device) {
    setRemoving('')
    setError('')
    setAdvanced(false)
    setDraft(newDraft(item))
  }
  function change(fields: Partial<Draft>) {
    if (draft) {
      const reset = ['host', 'port', 'auth'].some(key => key in fields)
      setDraft({ ...draft, ...fields, ...(reset && { credential: '' }) })
    }
    if (['host', 'port', 'directory', 'auth', 'credential'].some(key => key in fields)) {
      setError('')
    }
  }
  function save() {
    if (!draft) return
    const tags = [...new Set(draft.tags.split(/[,，]/).map(s => s.trim()).filter(Boolean))]
    if (tags.length > 12 || tags.some(tag => tag.length > 32)) {
      setAdvanced(true)
      setError(L('Use up to 12 tags, each up to 32 characters.', '最多添加 12 个标签，每个标签不超过 32 字。'))
      return
    }
    const ssh = address(draft)
    if (!ssh) {
      setError(L('Enter host or user@host.', '请填写主机名或用户@主机。'))
      return
    }
    if (ssh.directory !== '~' && !ssh.directory.startsWith('/')) {
      setAdvanced(true)
      setError(L('Use an absolute remote path.', '远程工作目录请使用绝对路径。'))
      return
    }
    const { label, purpose, enabled, checkOnly } = draft
    const device: DeviceInput = { ...ssh, label: label.trim() || ssh.hostAlias.slice(0, 100), purpose: purpose.trim(), tags, enabled, checkOnly }
    const checkSaved = !draft.original?.managed && (!keepCredential(draft) || !!draft.credential || ssh.directory !== draft.original?.directory)
    void submit('save', { action: 'save', id: draft.original?.id, device, auth: authentication(draft) }, false, checkSaved)
  }

  const devices = view?.devices ?? []
  const visible = devices.filter(item => [item.label, destination(item), item.purpose, ...item.tags].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
  const managed = draft?.original?.managed
  const missingCredential = draft && draft.auth !== 'key' && !keepCredential(draft) &&
    !(draft.auth === 'keychain' ? draft.credential : draft.credential.trim())
  const testButton = (key: string, onClick: () => void) =>
    <button type="button" disabled={locked || !view?.network || !!missingCredential} onClick={onClick}>
      {busy === key ? <LoaderCircle size={14} className="device-spin"/> : null}
      {busy === key ? L('Testing…', '测试中…') : L('Test connection', '测试连接')}
    </button>

  return <div className={embedded ? 'device-embedded' : 'general-scroll roppo-ui'}>
    <article ref={panel} className={'device-settings' + (embedded ? '' : ' settings-directory')} data-editing={editing || undefined}>
      {(!draft || !onEditorHeader) && <div className="device-heading">
        {draft && <button type="button" aria-label={L('Back to devices', '返回设备列表')} disabled={locked} onClick={showList}><ChevronLeft size={18}/></button>}
        {embedded ? <h3>{editorTitle ?? L('SSH devices', 'SSH 设备')}</h3> : <h1>{editorTitle ?? L('Devices', '设备连接')}</h1>}
        {!draft && view && <button className="device-primary" disabled={locked} onClick={() => start()}><Plus size={15}/>{L('Add device', '添加设备')}</button>}
      </div>}
      {!embedded && !draft && <p className="device-note">{L('Connect SSH hosts and let AI find them by name, purpose or tag.', '通过 SSH 连接远程机器。AI 可以按名称、用途或标签查找你已授权的设备。')}</p>}
      {!view && !error && <p role="status">{L('Loading devices…', '正在读取设备…')}</p>}
      {view && !view.network && <p className="device-warning" role="status">{L('Network access is off. You can save devices, but connection tests and AI access are unavailable.', '任务联网已关闭。可以保存设备，暂时无法测试连接或供 AI 使用。')}</p>}
      {view?.cleanupFailed && <p className="device-warning" role="alert">{L('Device updated. The old password could not be deleted from the Mac Keychain. Check the Roppo.SSH entries there.', '设备已更新，但旧密码未能删除。请在本机钥匙串中检查 Roppo.SSH 条目。')}</p>}
      {view && draft && <form className="device-editor" onSubmit={e => { e.preventDefault(); save() }} autoComplete="off">
        <fieldset disabled={locked} className="device-fields">
          <label className="device-field">
            {L('Display name', '显示名称')}
            <span className="device-name-input">
              <Globe size={16} aria-hidden="true"/>
              <input ref={editor} maxLength={100} placeholder={L('Use host name', '默认使用主机名')}
                value={draft.label} onChange={e => change({ label: e.target.value })}/>
            </span>
          </label>
          <label className="device-field">
            {L('Host name', '主机名')}
            <input required dir="ltr" disabled={managed} maxLength={318} spellCheck={false} autoCapitalize="none"
              placeholder={L('host.com or user@host.com', 'host.com 或 user@host.com')}
              value={draft.host} onChange={e => change({ host: e.target.value })}/>
          </label>
          <label className="device-field">
            <span>{L('SSH port', 'SSH 端口')} <small>{L('(optional)', '（可选）')}</small></span>
            <input disabled={managed} type="number" inputMode="numeric" min={1} max={65535}
              value={draft.port} onChange={e => change({ port: e.target.value })}/>
          </label>
          {managed
            ? <p className="device-note">{L('The host controls the SSH address and workspace.', '地址和工作区由宿主管理。')}</p>
            : <Authentication L={L} draft={draft} view={view} onChange={auth => change({ auth })}/>}
          {draft.auth === 'identity' && <label className="device-field">
            {L('Local identity file', '本机身份文件')}
            <input dir="ltr" spellCheck={false} autoCapitalize="none" maxLength={2048} required={!keepCredential(draft)}
              placeholder={keepCredential(draft) ? L('Leave blank to keep', '留空沿用原文件') : '~/.ssh/id_ed25519'}
              value={draft.credential} onChange={e => change({ credential: e.target.value })}/>
          </label>}
          {draft.auth === 'keychain' && <label className="device-field">
            {L('SSH password', 'SSH 密码')}
            <input type="password" dir="ltr" autoComplete="new-password" required={!keepCredential(draft)}
              placeholder={keepCredential(draft) ? L('Leave blank to keep', '留空沿用原密码') : L('Save to Mac Keychain', '密码保存在本机钥匙串')}
              value={draft.credential} onChange={e => change({ credential: e.target.value })}/>
          </label>}
          {draft.auth === 'onepassword' && <label className="device-field">
            {L('1Password field reference', '1Password 字段引用')}
            <input dir="ltr" spellCheck={false} maxLength={1024} required={!keepCredential(draft)}
              placeholder={keepCredential(draft) ? L('Leave blank to keep', '留空沿用原引用') : 'op://Private/Server/password'}
              value={draft.credential} onChange={e => change({ credential: e.target.value })}/>
          </label>}
          {draft.original?.auth === 'keychain' && draft.auth !== 'keychain' && <p className="device-note">
            {L('Saving deletes the old Keychain password.', '保存后会删除原钥匙串密码。')}
          </p>}
          <div className="device-options">
            <button type="button" aria-expanded={advanced} onClick={() => setAdvanced(!advanced)}>
              <ChevronRight size={14} aria-hidden="true"/>{L('Advanced', '高级设置')}
            </button>
            <Toggle label={L('Allow AI access', '允许 AI 使用')} checked={draft.enabled} disabled={locked} onChange={enabled => change({ enabled })}/>
          </div>
          {draft.enabled && <div className="device-permissions">
            <label className="device-check-limit">
              <input type="checkbox" checked={draft.checkOnly} onChange={e => change({ checkOnly: e.target.checked })}/>
              {L('Limit AI to connection checks', '仅允许 AI 检查连接')}
            </label>
            {!draft.checkOnly && <small>{draft.original?.workspace ? access(draft.original, L)
              : L('Remote commands follow chat approvals.', '远程命令沿用对话审批设置。')}</small>}
          </div>}
          {advanced && <>
            <label className="device-field">{L('Remote working directory', '远程工作目录')}
              <input dir="ltr" disabled={managed} maxLength={1024} placeholder={L('Login home directory', '默认使用登录用户的主目录')}
                value={draft.directory} onChange={e => change({ directory: e.target.value })}/>
            </label>
            <label className="device-field">{L('Purpose', '用途')}
              <input maxLength={240} placeholder={L('Model evaluation', '运行模型推理和评测')}
                value={draft.purpose} onChange={e => change({ purpose: e.target.value })}/>
            </label>
            <label className="device-field">{L('Tags', '标签')}
              <input maxLength={420} placeholder={L('GPU, A100, Linux', 'GPU，A100，Linux')}
                value={draft.tags} onChange={e => change({ tags: e.target.value })}/>
            </label>
          </>}
        </fieldset>
        <div className="device-actions">
          <button type="button" disabled={locked} onClick={showList}>{L('Cancel', '取消')}</button>
          <button className="device-primary" type="submit" disabled={locked || !draft.host.trim() || !!missingCredential}>
            {busy === 'save' ? L('Saving…', '保存中…') : L('Save', '保存')}
          </button>
        </div>
      </form>}
      {!draft && view && <>
        {!devices.length && <div className="device-empty">
          <div aria-hidden="true"><Laptop size={24}/><MoveRight size={18}/><Server size={23}/></div>
          <strong>{L('No remote devices yet', '尚未添加远程设备')}</strong>
          <p>{L('Give a server a tag like “GPU” and ask AI to check available memory on that device.', '给服务器添加「GPU」标签后，就可以让 AI 在这台设备上检查显存。')}</p>
        </div>}
        {devices.length > 1 && <label className="device-search"><Search size={15}/><input type="search" aria-label={L('Search devices', '搜索设备')} placeholder={L('Search by device, address, purpose or tag', '搜索设备名称、地址、用途或标签')} value={filter} onChange={e => setFilter(e.target.value)}/></label>}
        {!!devices.length && !visible.length && <p role="status">{L('No matching devices.', '没有匹配的设备。')}</p>}
        {visible.map(item => <section className="device-row" key={item.id} aria-label={item.label}>
          <div className="device-summary">
            <span className="device-icon"><Server size={18}/></span>
            <div><h3>{item.label}</h3><code>{destination(item)} · {item.directory}</code></div>
            <Toggle label={L('AI access', 'AI 使用')} disabled={locked} checked={item.enabled}
              onChange={enabled => void submit('toggle', { action: 'toggle', id: item.id, enabled })}/>
          </div>
          {item.purpose && <p className="device-purpose">{item.purpose}</p>}
          <div className="device-tags">
            {item.tags.map(tag => <span key={tag}>{tag}</span>)}
            <small>{authLabel(item.auth, L)} · {access(item, L)}{item.managed && L(' · Host managed', ' · 宿主管理')}</small>
          </div>
          {checks[item.id] && <ProbeResult result={checks[item.id]!} L={L}/>}
          {removing === item.id ? <div className="device-actions">
            <span>{L('Remove this connection? Remote files will be kept.', '移除此连接？远程文件将保留。')}</span>
            <button onClick={() => setRemoving('')} disabled={locked}>{L('Cancel', '取消')}</button>
            <button className="device-danger" disabled={locked} onClick={() => { setFilter(''); void submit('remove', { action: 'remove', id: item.id }) }}>{L('Confirm removal', '确认移除')}</button>
          </div> : <div className="device-actions">
            {testButton(item.id, () => void submit(item.id, { id: item.id }, true))}
            <button onClick={() => start(item)} disabled={locked}><Pencil size={13}/>{L('Edit', '编辑')}</button>
            {!item.managed && <button aria-label={L('Remove ', '移除') + item.label} disabled={locked} onClick={() => setRemoving(item.id)}><Trash2 size={15}/></button>}
          </div>}
        </section>)}
        {!!devices.length && <p className="device-note">{L('AI can discover enabled devices on the next turn. Disabling a device blocks new calls. An already started remote process may continue.', '启用后，AI 可从下一轮对话查找设备。关闭会阻止后续调用，远端已启动的进程可能继续运行。')}</p>}
      </>}
      {error && <div className="device-error" ref={alert} role="alert">{error}
        <button type="button" onClick={() => { showList(); setChecks({}); setView(undefined); setReload(n => n + 1) }}>{L('Reload', '重新读取')}</button>
      </div>}
    </article>
  </div>
}
