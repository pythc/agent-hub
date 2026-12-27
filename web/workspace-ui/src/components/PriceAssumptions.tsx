import { useState } from 'react';
import { Calculator, ChevronDown } from 'lucide-react';
import { useUiText } from '../live/interfaceText';
import type { UnitRates } from '../live/usage-price';
import './price-assumptions.css';

const empty = { input: '', cached: '', output: '' };
const fields = ['input', 'cached', 'output'] as const;
const labels = { input: '输入单价', cached: '缓存单价', output: '输出单价' };
const valid = (text: string) => /^(?:\d+(?:\.\d*)?|\.\d+)$/.test(text.trim());

/** A what-if price for the current comparison. No provider lookup or storage. */
export function PriceAssumptions({ onChange, rates }: {
  onChange: (rates: UnitRates | undefined) => void; rates?: UnitRates;
}) {
  const t = useUiText();
  const [draft, setDraft] = useState(() => rates ? {
    input: String(rates.input), output: String(rates.output), cached: String(rates.cached ?? ''),
  } : empty);
  const update = (next: typeof empty) => {
    setDraft(next);
    const { input, output, cached } = next;
    const complete = valid(input) && valid(output) && (!cached.trim() || valid(cached));
    onChange(complete ? {
      input: Number(input), output: Number(output),
      ...(cached.trim() && { cached: Number(cached) }),
    } : undefined);
  };
  const invalid = fields.some(field => !!draft[field].trim() && !valid(draft[field]));
  const started = fields.some(field => !!draft[field]);
  const ready = !invalid && !!draft.input.trim() && !!draft.output.trim();
  return <details className="rp-price">
    <summary>
      <Calculator size={14} />{t('估算费用')}
      <span>{t(ready ? '已设定单价' : '自填单价')}</span><ChevronDown size={13} />
    </summary>
    <p>{t('每百万 Token 的美元单价。所有模型按同一组单价估算，实际费用以账单为准。')}</p>
    <div className="rp-price-inputs">
      {fields.map(field => <label key={field}>{t(labels[field])}
        <input inputMode="decimal" maxLength={18} autoComplete="off" spellCheck={false}
          placeholder={field === 'cached' ? t('同输入') : '—'} value={draft[field]}
          aria-invalid={!!draft[field].trim() && !valid(draft[field])}
          onChange={event => update({ ...draft, [field]: event.target.value })} />
      </label>)}
    </div>
    <div className="rp-price-status">
      <span role="status">{invalid ? t('请输入非负数字，小数用点分隔。') :
        ready ? t('只使用完整用量。') : t('填入输入和输出单价，缓存单价可留空。')}</span>
      {started && <button type="button" onClick={() => update(empty)}>{t('清空单价')}</button>}
    </div>
  </details>;
}
