import { useState } from 'react';
import { Upload } from 'lucide-react';
import { MAX_FLOW_BYTES } from '../../../../../src/flow-graph-shared';
import { bindingsComplete, FlowBindingFields, prefillBindings, type ImportPreviewPayload } from '../../../../chat/workflows/FlowBindingFields';
import { command, WorkspaceRequestError } from '../../live/api';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import { SettingsSection } from './SettingsControls';
import { useSettingsAction } from './settings-data';

type Labels = (en: string, zh: string) => string;
export interface WorkflowPreview {
  raw: string;
  preview: ImportPreviewPayload;
}

export const duplicateWorkflow = (L: Labels) =>
  Error(L('A workflow with this ID already exists. Nothing was replaced.', '工作流 ID 已存在，未覆盖原工作流。'));

export async function previewWorkflow(file: File, L: Labels): Promise<WorkflowPreview> {
  if (file.size > MAX_FLOW_BYTES) {
    throw Error(L('Choose a workflow file up to 512 KB.', '请选择不超过 512 KB 的工作流文件。'));
  }
  const raw = await file.text();
  try {
    const preview = await command<ImportPreviewPayload>('/api/flows/import/preview', { raw });
    return { raw, preview };
  } catch (error) {
    if (error instanceof WorkspaceRequestError && error.status === 400) {
      throw Error(L('Invalid workflow. Choose a JSON file exported from Roppo.', '工作流文件无效，请选择从 Roppo 导出的 JSON 文件。'));
    }
    throw error;
  }
}

export function WorkflowImport({ data: { raw, preview }, onCancel, onImported }: {
  data: WorkflowPreview;
  onCancel: () => void;
  onImported: () => void;
}) {
  const { language } = useInterfacePreferences();
  const L: Labels = (en, zh) => language === 'en' ? en : zh;
  const action = useSettingsAction();
  const [bindings, setBindings] = useState(() => prefillBindings(preview, 'unique'));
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const { document, suggestions, risks } = preview;
  const warnings = risks.filter(risk => risk !== 'unverified_draft');
  const slots = [suggestions.models, suggestions.tools, suggestions.connectors].flatMap(group => Object.values(group));
  const missing = slots.some(ids => !ids.length);
  const confirm = () => action.run(async () => {
    try {
      await command('/api/flows/import/create', { raw, requestId, bindings });
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.code === 'flow_already_exists') {
        throw duplicateWorkflow(L);
      }
      if (error instanceof WorkspaceRequestError && error.status === 400) {
        throw Error(L('Check the workflow and local connections, then select the file again.', '请检查工作流内容和本机连接，再重新选择文件。'));
      }
      throw Error(L('Import could not be confirmed. Retry or refresh the library.', '暂时无法确认导入结果，请重试或刷新工作流列表。'));
    }
    onImported();
  });
  return <SettingsSection title={L('Import workflow', '导入工作流')} actions={
    <button type="button" className="settings-button" autoFocus disabled={action.busy} onClick={onCancel}>{L('Cancel', '取消')}</button>
  }>
    <div className="workflow-create workflow-import">
      <div>
        <strong>{document.name}</strong>
        <div className="settings-row-description">{document.id} · {document.version} · {document.status === 'verified'
          ? L('Verified', '已验证') : L('Unverified', '待验证')}</div>
      </div>
      {document.description && <div>{document.description}</div>}
      {warnings.length > 0 && <div>{L('Review before importing', '导入前请检查')}
        <ul>{warnings.map((risk, index) => <li key={index}>{risk}</li>)}</ul>
      </div>}
      {slots.length > 0 && <fieldset disabled={action.busy}>
        <FlowBindingFields suggestions={suggestions} value={bindings} L={L} change={next => {
          setBindings(next);
          setRequestId(crypto.randomUUID());
          action.clearError();
        }} />
      </fieldset>}
      {missing && <div role="alert">{L('Configure the missing connections in Settings, then select the file again.', '请先在设置中配置缺少的连接，再重新选择文件。')}</div>}
      {action.error && <div role="alert">{action.error}</div>}
      <div className="workflow-create-actions">
        <span>{L('Importing does not run the workflow.', '导入后不会自动运行。')}</span>
        <button type="button" className="settings-button workflow-primary" disabled={action.busy || !bindingsComplete(suggestions, bindings)}
          onClick={confirm}><Upload size={14} />{action.busy ? L('Importing…', '正在导入…') : L('Confirm import', '确认导入')}</button>
      </div>
    </div>
  </SettingsSection>;
}
