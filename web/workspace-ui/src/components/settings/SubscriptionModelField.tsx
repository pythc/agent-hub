import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { command } from '../../live/api';
import { SettingsButton, SettingsField, SettingsInput, SettingsSelect } from './SettingsControls';

type ModelOption = { value: string; label: string };

export function SubscriptionModelField({ account, value, onChange, disabled, reauthenticate }: {
  account: string; value: string; onChange: Dispatch<SetStateAction<string>>; disabled: boolean;
  reauthenticate?: () => void;
}) {
  const [options, setOptions] = useState<ModelOption[]>();
  const [manual, setManual] = useState(false);
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let current = true;
    setOptions(undefined);
    command<{ models: ModelOption[] }>('/subscription/models', { account, view: 'picker' }).then(({ models }) => {
      if (!current) return;
      setOptions(models);
      // Editing a saved connection must preserve its model, even if it left the catalog.
      if (models.length) onChange(previous => previous || models[0].value);
    }).catch(() => { if (current) setOptions([]); });
    return () => { current = false; };
  }, [account, retry, onChange]);

  const choices = options ?? [];
  const keep = value && !choices.some(item => item.value === value);
  return <SettingsField label="默认模型">
    {!options ? <div className="subscription-loading" role="status">正在读取可用模型…</div>
      : manual ? <div className="subscription-actions">
        <SettingsInput label="自定义订阅模型" value={value} onChange={onChange} placeholder="输入模型 ID" maxLength={300} disabled={disabled} />
        <SettingsButton variant="ghost" disabled={disabled} onClick={() => {
          if (choices.length && !value.trim()) onChange(choices[0].value);
          setManual(false);
        }}>返回</SettingsButton>
      </div>
      : choices.length ? <SettingsSelect ariaLabel="订阅可用模型" value={value}
        options={[...(keep ? [{value, label: value}] : []), ...choices, { value: '', label: '手动输入…' }]}
        onChange={next => next ? onChange(next) : setManual(true)} disabled={disabled} />
      : <div className="subscription-actions">
        <span role="status" className="settings-drawer-note">{value ? '当前模型为 ' + value : '暂时无法读取模型列表'}</span>
        <SettingsButton onClick={() => setRetry(n => n + 1)} disabled={disabled}>重试</SettingsButton>
        {reauthenticate && <SettingsButton variant="ghost" onClick={reauthenticate} disabled={disabled}>重新登录</SettingsButton>}
        <SettingsButton variant="ghost" onClick={() => setManual(true)} disabled={disabled}>手动输入</SettingsButton>
      </div>}
  </SettingsField>;
}
