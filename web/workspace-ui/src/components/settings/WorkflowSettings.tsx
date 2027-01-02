import { useId, useRef, useState } from 'react';
import { ArrowLeft, ArrowUp, ChevronRight, History, MousePointer2, Plus, RefreshCw, Search, Sparkles, Trash2, Upload, Workflow } from 'lucide-react';
import { command } from '../../live/api';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import { SettingsRow, SettingsSection, SettingsSegments } from './SettingsControls';
import { useSettingsAction, useSettingsResource } from './settings-data';
import { duplicateWorkflow, previewWorkflow, WorkflowImport, type WorkflowPreview } from './WorkflowImport';
import './settings.css';

interface FlowSummary {
  id: string;
  name: string;
  description: string;
  status: string;
  replacesFlowId?: string;
}

// The library returns save order. A change based on an older revision belongs to the same workflow.
function groupVersions(flows: FlowSummary[]) {
  const families = new Map<string, FlowSummary[]>();
  const byRevision = new Map<string, FlowSummary[]>();
  for (const flow of flows) {
    const family = byRevision.get(flow.replacesFlowId ?? '') ?? [];
    family.push(flow);
    byRevision.set(flow.id, family);
    const root = family[0].id;
    families.delete(root);
    families.set(root, family);
  }
  return [...families.values()].reverse();
}

interface Props {
  onOpen: (id?: string) => void;
  onBuild: (request: string) => Promise<void>;
}

export function WorkflowSettings({ onOpen, onBuild }: Props) {
  const promptId = useId();
  const picker = useRef<HTMLInputElement>(null);
  const importButton = useRef<HTMLButtonElement>(null);
  const { language } = useInterfacePreferences();
  const L = (en: string, zh: string) => language === 'en' ? en : zh;
  const [imported, setImported] = useState('');
  const preview = useSettingsAction();
  const library = useSettingsResource<FlowSummary[]>('/api/flows');
  const action = useSettingsAction();
  const [query, setQuery] = useState('');
  const [deleting, setDeleting] = useState('');
  const [view, setView] = useState<'library' | 'create' | FlowSummary[] | WorkflowPreview>('library');
  const [mode, setMode] = useState<'agent' | 'manual'>('agent');
  const [prompt, setPrompt] = useState('');
  const error = preview.error || action.error || library.error;
  const busy = action.busy || preview.busy;
  const back = <button className="settings-button" disabled={action.busy} onClick={() => setView('library')}>
    <ArrowLeft size={14} />返回
  </button>;
  if (view === 'create') return <SettingsSection title="新建工作流" actions={back}>
    <div className="workflow-create">
      <SettingsSegments label="构建方式" value={mode} onChange={setMode} disabled={action.busy}
        choices={[[ 'agent', 'Agent 构建' ], [ 'manual', '手动画布' ]]} />
      {mode === 'agent' ? <form onSubmit={event => {
        event.preventDefault();
        if (prompt.trim() && !action.busy) void action.run(() => onBuild(prompt.trim()));
      }}>
        <label htmlFor={promptId}>工作流需求</label>
        <textarea id={promptId} autoFocus value={prompt} disabled={action.busy}
          onChange={event => setPrompt(event.target.value)} placeholder="例如，上传会议纪要，提取待办、负责人和截止时间。" />
        <div className="workflow-create-actions">
          <span><Sparkles size={14} />将在新助理中构建</span>
          <button type="submit" disabled={!prompt.trim() || action.busy} className="settings-button workflow-primary">
            <ArrowUp size={15} />{action.busy ? '正在创建…' : '开始构建'}
          </button>
        </div>
      </form> : <div className="workflow-create-actions">
        <span><MousePointer2 size={14} />空白工作流</span>
        <button className="settings-button workflow-primary" onClick={() => onOpen()}>打开画布<ChevronRight size={14} /></button>
      </div>}
      {action.error && <div role="alert">{action.error}</div>}
    </div>
  </SettingsSection>;

  if (Array.isArray(view)) return <SettingsSection title="选择版本" actions={back}>
    {view.slice().reverse().map((flow, index) => (
      <SettingsRow key={flow.id} icon={index ? <History size={16} /> : <Workflow size={16} />}
        title={flow.name} description={`第 ${view.length - index} 版${index ? '' : ' · 最新'} · ${flow.status === 'verified' ? '已验证' : '待验证'}${flow.description ? ' · ' + flow.description : ''}`}>
        <button className={'settings-button' + (index ? '' : ' workflow-primary')} onClick={() => onOpen(flow.id)}>
          {index ? '打开此版' : '打开最新版'}<ChevronRight size={14} />
        </button>
      </SettingsRow>
    ))}
  </SettingsSection>;

  const returnToLibrary = () => {
    setView('library');
    requestAnimationFrame(() => importButton.current?.focus());
  };
  if (view !== 'library') return <WorkflowImport data={view} onCancel={returnToLibrary} onImported={() => {
    setQuery('');
    setImported(view.preview.document.name);
    library.reload();
    returnToLibrary();
  }} />;

  const term = query.trim().toLowerCase();
  const matches = groupVersions(library.value ?? []).filter(group =>
    group.some(flow => (flow.name + ' ' + flow.description).toLowerCase().includes(term)));
  const selectFile = (file: File) => preview.run(async () => {
    setDeleting('');
    setImported('');
    action.clearError();
    const data = await previewWorkflow(file, L);
    if (library.value?.some(flow => flow.id === data.preview.document.id)) throw duplicateWorkflow(L);
    setView(data);
  });
  return <SettingsSection title="全部工作流" hint={String(matches.length)} actions={
    <div className="workflow-library-actions">
      <button className="settings-button workflow-icon" aria-label="刷新工作流" title="刷新工作流" disabled={busy || library.refreshing}
        onClick={() => { preview.clearError(); setImported(''); library.reload(); }}><RefreshCw size={14} /></button>
      <input ref={picker} type="file" hidden accept=".json,application/json" onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        if (file) void selectFile(file);
      }} />
      <button type="button" className="settings-button" ref={importButton} disabled={busy} onClick={() => picker.current?.click()}>
        <Upload size={14} />{preview.busy ? L('Reading…', '读取中…') : L('Import JSON', '导入 JSON')}
      </button>
      <button className="settings-button workflow-primary" disabled={busy} onClick={() => {
        setDeleting(''); setImported(''); action.clearError(); preview.clearError(); setView('create');
      }}><Plus size={14} />新建工作流</button>
    </div>
  }>
    <div className="workflow-search">
      <label className="settings-search">
        <Search size={15} />
        <input type="search" placeholder="搜索工作流" aria-label="搜索工作流" value={query} onChange={e => { setImported(''); setQuery(e.target.value); }} />
      </label>
    </div>
    {imported && <div className="settings-row" role="status">{L('Imported', '已导入')} {imported}</div>}
    {error && <div className="settings-row" role="alert">{error}</div>}
    {!matches.length && !error && <SettingsRow title={library.refreshing ? '正在加载…' : query ? '未找到匹配的工作流' : '暂无工作流'} />}
    {matches.map(versions => {
      const flow = versions[versions.length - 1];
      return <SettingsRow key={flow.id} title={flow.name} icon={<Workflow size={16} />}
        description={deleting === flow.id ? '确定删除当前版本？' : <span className="workflow-summary" title={flow.description}>
          {flow.status === 'verified' ? '已验证' : '待验证'} · {versions.length} 个版本{flow.description && ' · ' + flow.description}
        </span>}>
        {deleting === flow.id ? <>
          <button className="settings-button" onClick={() => setDeleting('')}>取消</button>
          <button className="settings-button" disabled={action.busy} onClick={() => action.run(async () => {
            await command('/api/flows/' + encodeURIComponent(flow.id) + '/delete', {});
            setDeleting('');
            library.reload();
          })}>确认删除</button>
        </> : <>
          <button className="settings-button" disabled={busy} onClick={() => { setDeleting(''); preview.clearError(); setView(versions); }}>打开<ChevronRight size={13} /></button>
          <button className="settings-button workflow-icon" title="删除当前版本" aria-label={'删除 ' + flow.name} disabled={busy}
            onClick={() => { setImported(''); preview.clearError(); setDeleting(flow.id); }}><Trash2 size={14} /></button>
        </>}
      </SettingsRow>;
    })}
  </SettingsSection>;
}
