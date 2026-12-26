import { Fragment, useEffect, useRef, useState } from 'react';
import { request, threadPath } from '../live/api';
import { matchesEdit, type EditApproval } from '../live/edit-approval';
import { useUiText } from '../live/interfaceText';
import { approvalMessage, type Approval } from '../live/request-cards';
import './edit-approval.css';

type RecordView = { id: string; kind: string; request?: Approval };

export function useFullEdit(edit?: EditApproval, conversationId?: string) {
  const [full, setFull] = useState<EditApproval>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const abort = useRef<AbortController>();
  useEffect(() => {
    setBusy(false); setFailed(false); setFull(undefined);
    return () => abort.current?.abort();
  }, [edit?.id, conversationId]);
  const resolved = edit && matchesEdit(edit, full) ? full : undefined;

  async function load() {
    if (!edit || !conversationId || busy) return;
    setBusy(true);
    setFailed(false);
    const controller = new AbortController();
    abort.current = controller;
    try {
      const query = new URLSearchParams({ kind: 'request', id: edit.id });
      const value = await request<RecordView>(threadPath(conversationId, '/work-detail?' + query), {
        signal: controller.signal, cache: 'no-store',
      });
      if (controller.signal.aborted) return;
      const card = value.kind === 'approval' && value.id === edit.id && value.request?.state === 'pending'
        ? approvalMessage(value.request).approvalCard : undefined;
      if (!card || card.blocked || !matchesEdit(edit, card.edit)) setFailed(true);
      else setFull(card.edit);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return { resolved, busy, failed, load };
}

// Preserve line breaks and tabs. Make directional controls and CR visible.
const visible = (text: string) => text.replace(/[\u0000-\u0008\u000B-\u001F\u007F\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,
  c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

export function EditApprovalPreview({ edit, onLoad, busy, failed, hideNotice }: {
  edit: EditApproval; onLoad?: () => void; busy?: boolean; failed?: boolean; hideNotice?: boolean;
}) {
  const t = useUiText();
  return <div className="edit-approval">
    {!hideNotice && edit.notice && <p>{edit.notice}</p>}
    <dl>
      <dt>{t('文件')}</dt><dd>{visible(edit.path)}</dd>
      {edit.details.map(({ label, value }) => <Fragment key={label}><dt>{t(label)}</dt><dd>{visible(value)}</dd></Fragment>)}
      <dt>{t('文件版本')}</dt><dd>{edit.revision === 'new' ? t('新建文件') : edit.revision}</dd>
    </dl>
    {edit.blocks?.map((part, idx) => <div key={idx} className="edit-approval-change">
      {(part.startLine || part.endLine) && <small>
        {part.startLine && t('起始行') + ' ' + part.startLine}
        {part.startLine && part.endLine && ' · '}
        {part.endLine && t('结束行') + ' ' + part.endLine}
      </small>}
      {part.oldText && <pre dir="ltr" data-edit="remove"><span>−</span><code>{visible(part.oldText)}</code></pre>}
      {part.newText && <pre dir="ltr" data-edit="add"><span>+</span><code>{visible(part.newText)}</code></pre>}
      {!part.oldText && !part.newText && <small>{t('空文件')}</small>}
    </div>)}
    {edit.blocks ? <details><summary>{t('原始变更文本')}</summary><pre>{edit.change}</pre></details> : <>
      <p role="status">{t(failed || !onLoad ? '无法确认完整变更，暂时无法允许。' : '变更内容较长，请先读取完整变更。')}</p>
      {onLoad && <button type="button" disabled={busy} onClick={onLoad}>{t(busy ? '正在加载…' : '读取完整变更')}</button>}
    </>}
  </div>;
}
