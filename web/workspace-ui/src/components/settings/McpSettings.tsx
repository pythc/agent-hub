import { useState, type FormEvent } from 'react';
import { Check, Cloud, Plus, RefreshCw, Server, Terminal, Trash2, Unplug } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';
import { command } from '../../live/api';
import { TagTokenInput } from '../ui/RoppoPrimitives';
import { SettingsButton, SettingsDisclosure, SettingsField, SettingsInput, SettingsNotice, SettingsRow, SettingsSection, SettingsSelect, SettingsSwitch } from './SettingsControls';
import { type ConnectionSettings, useConfiguration, useSettingsAction } from './settings-data';

// Parse argv literally. No shell, interpolation, globbing or command substitution.
export function splitMcpCommand(value:string) {
  const args:string[]=[];
  let token='', quote='', started=false;
  for(let i=0;i<value.length;i++){
    const char=value[i];
    if (char==='\\' && quote!=="'" && i+1<value.length && /[\s"'\\]/.test(value[i+1])) {token+=value[++i];started=true;}
    else if(quote){if(char===quote)quote='';else token+=char;}
    else if(char==='"'||char==="'"){quote=char;started=true;}
    else if(/\s/.test(char)){if(started)args.push(token); token='';started=false;}
    else {token+=char;started=true;}
  }
  if(quote)throw Error('启动命令的引号没有闭合');
  if(started)args.push(token);
  if(!args[0])throw Error('请输入启动命令');
  return {kind:'stdio' as const,command:args[0],args:args.slice(1)};
}

export function McpSettings({addSearch}: {addSearch: boolean}) {
  const t = useUiText();
  const config=useConfiguration();
  const action=useSettingsAction();
  const snapshot=config.value?.current;
  const [discovered,setDiscovered]=useState<Record<string,string[]>>({});
  const [receipt,setReceipt]=useState('');
  const [removing,setRemoving]=useState('');
  const [catalog,setCatalog]=useState<string[]>([]);
  const [grants,setGrants]=useState<string[]>([]);
  const servers=(config.value?.toolConnections ?? []).flatMap(item=>{
    const def=snapshot?.config.toolConnections[item.id];
    if (!def) return [];
    const transport=def.transport;
    const direct=snapshot?.config.execution.direct?.toolConnections?.includes(item.id)??false;
    return [{...item,def,direct,name:item.label,endpoint:transport.kind==='stdio'?transport.command:
      transport.kind==='http'?new URL(transport.url).origin:'由宿主部署',
      editable:transport.kind==='stdio'||transport.kind==='http',
      tools:[...new Set([...item.allowedTools,...(def.availableTools??[]),...(discovered[item.id]??[])])].map(name=>({
        name,enabled:item.allowedTools.includes(name),readOnly:def.readOnlyTools?.includes(name)??false
      }))}];
  });
  const enabledCount=servers.filter(s=>s.enabled).length;
  const activeToolCount=servers.reduce((sum,item)=>sum+(item.enabled?item.allowedTools.length:0),0);
  const [adding, setAdding] = useState(addSearch);
  const [webSearch, setWebSearch] = useState(addSearch);
  const [newName, setNewName] = useState(addSearch ? 'web-search' : '');
  const [newTransport, setNewTransport] = useState<'stdio' | 'http'>('stdio');
  const [newEndpoint, setNewEndpoint] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [reloadingId, setReloadingId] = useState<string | null>(null);

  const revision=snapshot?.revision;
  const reset=()=>{setCatalog([]);setGrants([]);setReceipt('');};
  const handleAdd=(event:FormEvent)=>{
    event.preventDefault();
    if(!newEndpoint.trim()||!newName.trim()||!revision && revision!==0)return;
    void action.run(async()=>{
      const transport=newTransport==='stdio'?splitMcpCommand(newEndpoint):{kind:'http',url:newEndpoint.trim()};
      if(!catalog.length){
        const result=await command<{tools:string[];total:number}>('/api/settings/mcp/discover',{revision,transport});
        if(!result.tools.length) throw Error('未发现可授权的工具');
        setCatalog(result.tools);
        setReceipt(result.total>result.tools.length?'仅展示前 150 个可用工具。请选择允许调用的工具。':'选择允许调用的工具。新服务默认不授予普通会话。');
        return;
      }
      if(!grants.length)return;
      const result=await command<{id:string}>('/api/settings/mcp',{revision,label:newName.trim(),transport,enabled:true,direct:false,...(webSearch && {webSearch:true}),
        allowedTools:grants,availableTools:catalog,readOnlyTools:[],assistantReadTools:[]});
      setExpandedId(result.id);setAdding(false);setWebSearch(false);setNewName('');setNewEndpoint('');reset();config.reload();
    },config.reload);
  };
  const reconnect=(id:string)=>void action.run(async()=>{
    setReloadingId(id);setReceipt('');
    try{
      const list=servers.filter(s=>s.enabled&&(id==='all'||s.id===id));
      const failed:string[]=[];
      for(const item of list){
        try {
          const response=await command<{tools:string[]}>('/api/settings/mcp/check',{revision,id:item.id});
          setDiscovered(old=>({...old,[item.id]:response.tools}));
          if(item.allowedTools.some(name=>!response.tools.includes(name)))failed.push(item.name);
        }catch{failed.push(item.name);}
      }
      config.reload();
      setReceipt(failed.length?'连接失败或部分工具不可用 · '+failed.join('、'):list.length?'已重新连接 '+list.length+' 个服务':'已更新服务列表');
    }finally{setReloadingId(null);}
  });
  const edit=(m:typeof servers[number],enabled:boolean,allowedTools=m.allowedTools)=>void action.run(async()=>{
    if(!allowedTools.length)throw Error('至少保留一项授权，或关闭整个服务。');
    await command('/api/settings/mcp',{revision,id:m.id,label:m.name,enabled,direct:m.direct,allowedTools,
      availableTools:m.tools.map(t=>t.name), readOnlyTools:m.def.readOnlyTools?.filter(t=>allowedTools.includes(t))??[],
      assistantReadTools:m.def.assistantReadTools?.filter(t=>allowedTools.includes(t))??[]});
    setReceipt('');config.reload();
  },config.reload);
  const remove=(id:string)=>{
    if(removing!==id){setRemoving(id);return;}
    void action.run(async()=>{await command('/api/settings/mcp/remove',{revision,id});setRemoving('');setExpandedId(null);config.reload();},config.reload);
  };
  const toggleAdd = () => {
    reset();
    action.clearError();
    setWebSearch(false);
    setNewName('');
    setNewEndpoint('');
    setRemoving('');
    setExpandedId(null);
    setAdding(!adding);
  };
  if (!snapshot) return <SettingsNotice error={config.error} reload={config.reload} loading />;
  const add = <SettingsButton variant="primary" size={servers.length ? 'sm' : 'md'}
    icon={<Plus size={15} />} disabled={action.busy || config.refreshing} onClick={toggleAdd}>添加 MCP</SettingsButton>;
  const busy = action.busy || config.refreshing;
  const local = newTransport === 'stdio';
  return <>
    {!servers.length && !adding && !config.refreshing && <div className="settings-mcp-empty">
      <div className="settings-mcp-diagram" aria-hidden="true">
        <Terminal size={21} /><i /><Unplug size={36} strokeWidth={1.5} /><i /><Cloud size={22} />
      </div>
      <h3>{t('连接第一个 MCP 服务')}</h3>
      <p>{t('通过本地命令或远程地址连接服务，再选择允许 Roppo 调用的工具。')}</p>
      {add}
    </div>}
    {adding && <SettingsSection title={webSearch ? '配置网页检索服务' : '添加 MCP 服务'}>
      <form className="settings-form settings-pad settings-mcp-form" onSubmit={handleAdd}>
        <div className="settings-mcp-fields">
          <SettingsField label={t('服务名称')}>
            <SettingsInput label="MCP 服务名称" disabled={busy} maxLength={100} value={newName}
              onChange={setNewName} placeholder={t('例如 github-mcp')} />
          </SettingsField>
          <SettingsField label={t('连接方式')}>
            <SettingsSelect disabled={busy} ariaLabel="MCP 传输方式" value={newTransport}
              onChange={v => { if (v !== newTransport) { reset(); setNewEndpoint(''); setNewTransport(v as 'stdio' | 'http'); } }}
              options={[{value:'stdio',label:t('本地命令 (stdio)')},{value:'http',label:t('远程端点 (HTTP)')}]} />
          </SettingsField>
        </div>
        <SettingsField label={t(local ? '启动命令' : '服务地址')}>
          <SettingsInput label={local ? 'MCP 启动命令' : 'MCP 服务地址'} disabled={busy} value={newEndpoint}
            onChange={value => {reset(); setNewEndpoint(value);}}
            placeholder={local ? 'npx -y @org/mcp-server' : 'https://example.com/mcp'} />
        </SettingsField>
        {webSearch && <p className="settings-drawer-note">请选择 web_search，保存后到连接器中启用。</p>}
        {receipt && <p className="settings-drawer-note" role="status">{receipt}</p>}
        {catalog.length > 0 && <div className="settings-tool-chips">{catalog.map(name =>
          <button key={name} type="button" disabled={busy} aria-pressed={grants.includes(name)}
            onClick={() => setGrants(old => old.includes(name) ? old.filter(t => t !== name) : [...old,name])}>
            {grants.includes(name) && <Check size={12} />}{name}
          </button>)}</div>}
        <div className="settings-form-footer">
          <SettingsButton variant="ghost" disabled={busy} onClick={toggleAdd}>取消</SettingsButton>
          <SettingsButton type="submit" variant="primary"
            disabled={busy || !newName.trim() || !newEndpoint.trim() || (!!catalog.length && !grants.length)}>
            {action.busy ? '处理中…' : catalog.length ? '确认添加' : '连接并加载'}
          </SettingsButton>
        </div>
      </form>
    </SettingsSection>}
    <SettingsNotice error={action.error} />
    {!adding && receipt && <p className="settings-drawer-note" role="status">{receipt}</p>}
    {servers.length > 0 && <SettingsSection title={`已启用 ${enabledCount} / ${servers.length} 个服务 · 已授权 ${activeToolCount} 个工具`}
      actions={!adding && <>
        {enabledCount > 0 && <SettingsButton variant="ghost" icon={<RefreshCw size={13} />}
          disabled={busy} onClick={() => reconnect('all')}>{reloadingId === 'all' ? '刷新中…' : '全部刷新'}</SettingsButton>}
        {add}
      </>}>
      {servers.map(m => {
        const expanded = expandedId === m.id;
        return <div key={m.id} className="settings-mcp-service">
          <SettingsRow title={m.name} icon={m.transport === 'stdio' ? <Terminal size={17} /> : <Server size={17} />}
            description={m.transport === 'http' ? m.endpoint : m.transport+' · '+m.endpoint}>
            <SettingsButton variant={expanded ? 'secondary' : 'ghost'} aria-expanded={expanded} disabled={adding}
              onClick={() => {setRemoving(''); setExpandedId(expanded ? null : m.id);}}>
              {t('工具')} {m.allowedTools.length}/{m.tools.length}
            </SettingsButton>
            <SettingsButton variant="ghost" size="icon" title="重新连接并刷新工具" icon={<RefreshCw size={14} />}
              disabled={!m.enabled || busy || adding} onClick={() => reconnect(m.id)} />
            <SettingsSwitch checked={m.enabled} label={'启用 '+m.name} disabled={busy || adding} onChange={val => edit(m,val)} />
          </SettingsRow>
          {expanded && <div className="settings-mcp-details">
            <div className="settings-compact-row">
              <span className="settings-drawer-note">{m.enabled ? '已启用' : '已停用'} · {m.direct ? '已授权普通会话' : '未授权普通会话'}</span>
              {m.editable && <div className="settings-form-footer">
                {removing === m.id && <SettingsButton onClick={() => setRemoving('')}>取消</SettingsButton>}
                <SettingsButton variant={removing === m.id ? 'danger' : 'ghost'} icon={<Trash2 size={13} />}
                  disabled={busy || adding} onClick={() => remove(m.id)}>{removing === m.id ? '确认移除' : '移除服务'}</SettingsButton>
              </div>}
            </div>
            <div className="settings-tool-chips">{m.tools.map(tool =>
              <button key={tool.name} type="button" aria-pressed={tool.enabled} disabled={busy || adding}
                onClick={() => edit(m,m.enabled,tool.enabled ? m.allowedTools.filter(t => t !== tool.name) : [...m.allowedTools,tool.name])}>
                {tool.enabled && <Check size={12} />}{tool.name}<small>{tool.readOnly ? '只读' : '非只读'}</small>
              </button>)}</div>
            <SettingsDisclosure title="服务与委派权限">
              <McpEditor key={snapshot.revision} id={m.id} definition={m.def} direct={m.direct} revision={snapshot.revision} reload={config.reload}/>
            </SettingsDisclosure>
          </div>}
        </div>;
      })}
    </SettingsSection>}
  </>;
}

function McpEditor({ id, definition, direct = false, revision, reload }: {
  id: string; definition: ConnectionSettings; direct?: boolean; revision: number; reload: () => void;
}) {
  const [name, setName] = useState(definition?.label ?? id ?? '');
  const [enabled, setEnabled] = useState(definition?.enabled ?? true);
  const [granted, setGranted] = useState(direct);
  const [allow, setAllow] = useState(definition?.allowedTools ?? []);
  const [reads, setReads] = useState(definition?.readOnlyTools ?? []);
  const [delegated, setDelegated] = useState(definition?.assistantReadTools ?? []);
  const action = useSettingsAction();
  const supportsDirect = !definition || ['stdio', 'http'].includes(definition.transport.kind);
  const allowedReads = reads.filter(tool => allow.includes(tool));
  const allowedDelegated = delegated.filter(tool => allowedReads.includes(tool));
  const valid = name.trim() && allow.length >= 1;
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    if (!valid) return;
    void action.run(async () => {
      await command('/api/settings/mcp', {
        ...(id && { id }), revision, label: name.trim(), enabled, direct: supportsDirect && granted, allowedTools: allow,
        readOnlyTools: allowedReads, assistantReadTools: allowedDelegated,
      });
      reload();
    }, reload);
  }}>
    <SettingsField label="服务名称"><SettingsInput label="MCP 服务名称" value={name} onChange={setName} maxLength={100} /></SettingsField>
    <SettingsField label="允许调用的工具">
      <TagTokenInput tags={allow} onChange={setAllow} placeholder="输入工具名称后回车…" />
    </SettingsField>
    {allow.length > 0 && <div className="settings-tool-grants">
      <div className="settings-drawer-note"><span>工具</span><span>只读</span><span>可委派</span></div>
      {allow.map(tool => <div key={tool}>
        <code>{tool}</code>
        <SettingsSwitch label={'只读 ' + tool} checked={allowedReads.includes(tool)} onChange={value =>
          setReads(list => value ? [...list, tool] : list.filter(item => item !== tool))} />
        <SettingsSwitch label={'可委派 ' + tool} checked={allowedDelegated.includes(tool)}
          disabled={!allowedReads.includes(tool)}
          onChange={value => setDelegated(list => value ? [...list, tool] : list.filter(item => item !== tool))} />
      </div>)}
    </div>}
    <SettingsRow title="启用服务"><SettingsSwitch label="启用 MCP 服务" checked={enabled} disabled={action.busy} onChange={setEnabled} /></SettingsRow>
    {supportsDirect && <SettingsRow title="授予普通会话">
      <SettingsSwitch label="授予普通会话使用 MCP" checked={granted} disabled={action.busy} onChange={setGranted} />
    </SettingsRow>}
    <div className="settings-form-footer">
      <SettingsButton type="submit" disabled={action.busy || !valid}>保存 MCP 配置</SettingsButton>
    </div>
    <SettingsNotice error={action.error} />
  </form>;
}
