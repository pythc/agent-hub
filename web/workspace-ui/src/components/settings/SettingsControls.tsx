import { useUiText } from '../../live/interfaceText';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { RoppoAccordion, RoppoButton, RoppoInput, RoppoSegmented, RoppoSelect, RoppoSwitch } from '../ui/RoppoPrimitives';

export function SettingsSection({ title, children, hint, actions }: { title: string; children: ReactNode; hint?: ReactNode; actions?: ReactNode }) {
  const id = useId();
  const t = useUiText();
  return (
    <section className="settings-section" aria-labelledby={id}>
      <div className="settings-section-head"><h3 id={id}>{t(title)}{hint && <small>{hint}</small>}</h3>{actions}</div>
      <div className="settings-card">{children}</div>
    </section>
  );
}

export function SettingsRow({ title, description, icon, children, danger }: {
  title: string; description?: ReactNode; icon?: ReactNode; children?: ReactNode; danger?: boolean;
}) {
  const t = useUiText();
  return (
    <div className="settings-row" data-danger={danger}>
      {icon && <span className="settings-row-icon">{icon}</span>}
      <div className="settings-row-copy">
        <div className="settings-row-title">{t(title)}</div>
        {description && <div className="settings-row-description">{typeof description === 'string' ? t(description) : description}</div>}
      </div>
      {children && <div className="settings-row-actions">{children}</div>}
    </div>
  );
}

export function SettingsSelect(props: ComponentProps<typeof RoppoSelect>) {
  return <div className="settings-select"><RoppoSelect {...props} fitDialog /></div>;
}

export function SettingsSegments<T extends string | number>({ label, choices, value, onChange, disabled }: {
  label: string; choices: ReadonlyArray<readonly [T, string]>; value: T; onChange: (next: T) => void; disabled?: boolean;
}) {
  const id = useId();
  const t = useUiText();
  return <RoppoSegmented id={id} ariaLabel={label} value={String(value)} disabled={disabled}
    items={choices.map(([choice, text]) => ({ value: String(choice), label: t(text) }))}
    onChange={selected => {
      const choice = choices.find(([key]) => String(key) === selected);
      if (choice) onChange(choice[0]);
    }} />;
}

export function SettingsSwitch({ label, ...props }: { label: string } & Pick<ComponentProps<typeof RoppoSwitch>, 'checked' | 'onChange' | 'disabled'>) {
  return <RoppoSwitch {...props} ariaLabel={label} />;
}

export function SettingsField({ label, children }: { label: string; children: ReactNode }) {
  return <div className="settings-field"><span>{label}</span>{children}</div>;
}

export function SettingsInput({ label, type, autoComplete, disabled, maxLength, ...props }:
  Pick<ComponentProps<typeof RoppoInput>, 'value' | 'onChange' | 'placeholder' | 'type'> & {
    label: string; disabled?: boolean; maxLength?: number; autoComplete?: string;
  }) {
  return <RoppoInput {...props} type={type} clearable={false}
    inputProps={{ 'aria-label': label, autoComplete: autoComplete ?? 'off', disabled, maxLength }} />;
}

export function SettingsButton(props: ComponentProps<typeof RoppoButton>) {
  const t = useUiText();
  return <RoppoButton size="sm" variant="outline" {...props}>{typeof props.children === 'string' ? t(props.children) : props.children}</RoppoButton>;
}

export function SettingsDisclosure({ title, description, icon, actionLabel, additionalAction, children }: {
  title: string; description?: string; icon?: ReactNode; actionLabel?: string; additionalAction?: ReactNode; children: ReactNode;
}) {
  const id = useId();
  const t = useUiText();
  return <RoppoAccordion inset initialOpen={false}
    items={[{ id, title: t(title), description: description && t(description), icon, actionLabel, additionalAction, content: <div className="settings-drawer">{children}</div> }]} />;
}

export function SettingsNotice({ error, reload, loading }: { error?: string; reload?: () => void; loading?: boolean }) {
  if (error) return <div className="settings-notice" role="alert"><span>{error}</span>
    {reload && <SettingsButton onClick={reload}>重新读取</SettingsButton>}
  </div>;
  return loading ? <p className="settings-loading" role="status">正在读取设置…</p> : null;
}
