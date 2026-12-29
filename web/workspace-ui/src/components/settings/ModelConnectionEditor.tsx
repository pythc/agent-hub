import { useState } from 'react';
import { command } from '../../live/api';
import { SubscriptionModelField } from './SubscriptionModelField';
import { SettingsButton, SettingsField, SettingsInput } from './SettingsControls';
import { type BackendSettings, type ModelConnectionCheck } from './settings-data';

export type ApiProtocol = 'openai-responses' | 'openai-chat' | 'anthropic' | 'gemini';
export type ModelDefinition =
  | {kind: 'api'; protocol: ApiProtocol; baseUrl: string; model: string; apiKey?: string}
  | {kind: 'opencode-local'; model: string}
  | {kind: 'codex'; command?: string; model?: string}
  | {kind: 'subscription'; account: string; model: string; owner: {source: string; actor: string}; backgroundAuthorized: true}
  | {kind: 'existing'; id: string; apiKey?: string};

export async function applyModelConnection(revision: number, connection: ModelDefinition, name?: string) {
  const { id } = await command<{ id: string }>('/entry-setup/model/plan', {
    revision, connection, ...(name?.trim() ? { name: name.trim() } : {}), select: false,
  });
  await checkAndApplyModelPlan(id);
}

export async function checkAndApplyModelPlan(id: string) {
  const result = await command<ModelConnectionCheck>('/entry-setup/model/check', { id });
  if (!result.ok) {
    const failed = result.checks.find(check => check.status !== 'ok');
    throw new Error(failed?.detail ?? failed?.code ?? '连接检查未通过');
  }
  return applyCheckedPlan(id);
}

export async function applyCheckedPlan(id:string) {
  const receipt = await command<{ applied: boolean }>('/entry-setup/model/apply', { id });
  if (!receipt.applied) throw new Error('连接未保存');
}

type SaveProps = { save: (connection: ModelDefinition) => void; busy: boolean };
export function CliConnection({ save, busy }: SaveProps) {
  const [commandPath, setCommandPath] = useState('');
  const [model, setModel] = useState('');
  return <form className="settings-form" onSubmit={event => {
    event.preventDefault();
    save({ kind: 'codex', ...(commandPath.trim() ? { command: commandPath.trim() } : {}), ...(model.trim() ? { model: model.trim() } : {}) });
  }}>
    <SettingsField label="Codex CLI 可执行文件">
      <SettingsInput label="Codex 可执行文件" value={commandPath} placeholder="使用宿主默认命令" onChange={setCommandPath} disabled={busy} />
    </SettingsField>
    <SettingsField label="模型（选填）">
      <SettingsInput label="CLI 模型 ID" value={model} placeholder="沿用 CLI 默认" onChange={setModel} disabled={busy} />
    </SettingsField>
    <div className="settings-form-footer">
      <SettingsButton type="submit" variant="primary" disabled={busy}>{busy ? '检测中…' : '检测并保存'}</SettingsButton>
    </div>
  </form>;
}
export function ExistingModelConnection({ id, definition, label, save, rotateKey, busy }: {
  id: string; label: string; definition: BackendSettings; save: (backend: BackendSettings) => void;
  rotateKey: (definition: ModelDefinition) => void; busy: boolean;
}) {
  const [name, setName] = useState(definition.label ?? label);
  const [model, setModel] = useState(definition.model ?? '');
  const [key, setKey] = useState('');
  const ownKey = definition.kind !== 'codex' && definition.kind !== 'plugin' && !definition.subscription && definition.baseUrl !== 'opencode://local';
  const requiredModel = definition.kind !== 'codex' && definition.kind !== 'plugin';
  return <>
    <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      save({ ...definition, label: name.trim(), model: model.trim() || undefined });
    }}>
      <SettingsField label="显示名称"><SettingsInput label="模型连接显示名称" value={name} onChange={setName} maxLength={100} /></SettingsField>
      {definition.subscription
        ? <SubscriptionModelField account={definition.subscription.account} value={model} onChange={setModel} disabled={busy} />
        : <SettingsField label="默认模型"><SettingsInput label="连接默认模型" value={model} onChange={setModel} maxLength={300} /></SettingsField>}
      <div className="settings-form-footer">
        <SettingsButton type="submit" disabled={busy || !name.trim() || (requiredModel && !model.trim())}>保存模型配置</SettingsButton>
      </div>
    </form>
    {ownKey && <form className="settings-form" onSubmit={event => {
      event.preventDefault();
      if (key.trim()) rotateKey({ kind: 'existing', id, apiKey: key.trim() });
    }}>
      <SettingsField label="更新 API Key"><SettingsInput label="新的 API Key" type="password" value={key} onChange={setKey} /></SettingsField>
      <div className="settings-form-footer"><SettingsButton type="submit" disabled={busy || !key.trim()}>验证并更新 API Key</SettingsButton></div>
    </form>}
  </>;
}
