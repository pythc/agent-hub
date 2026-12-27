import { useUiText } from '../../live/interfaceText';
import { receiptStates, type PeerReceipt } from '../../live/station';
import { CopyButton } from '../preserved/CopyButton';

export function OperationId({ id }: { id: string }) {
  const t = useUiText();
  return <div className="station-operation">
    <code dir="ltr" title={t('操作 ID')}>{id}</code>
    <CopyButton value={id} label={t('复制操作 ID') + ' ' + id.slice(0, 8)} className="station-copy-id" />
  </div>;
}

export function ReceiptLine({ row, title, time, pairing }: { row: PeerReceipt; title: string; time: string; pairing?: string }) {
  const t = useUiText();
  return <>
    <div className="station-record-heading">
      <bdi>{title}</bdi><span data-issue={row.state === 'unknown' || row.state === 'rejected' || undefined}>
        {t(receiptStates[row.state])}
      </span>
    </div>
    <small><time>{time}</time> · {t(row.agent ? '助理' : '手动')} · {t(row.action === 'send' ? '发消息' : '停止任务')}</small>
    {pairing && <small><bdi>{pairing}</bdi></small>}
    <OperationId id={row.operationId} />
  </>;
}

export function ReceiptSwitch({ label, items, second, onChange }: {
  label: string; items: [string, string]; second: boolean; onChange: (value: boolean) => void;
}) {
  const t = useUiText();
  return <div role="group" aria-label={t(label)} className="station-receipt-switch">
    {items.map((item, index) => <button type="button" key={item} onClick={() => onChange(!!index)}
      aria-pressed={second === !!index}>{t(item)}</button>)}
  </div>;
}
