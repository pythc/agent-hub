import { useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'framer-motion';
import { ChevronDown, X } from 'lucide-react';
import type { useWorkspaceData } from '../live/WorkspaceData';
import type { MessageAttempt } from '../live/message-attempt';
import { useUiText } from '../live/interfaceText';
import { DraftPatchNotice, useDraftPatchNotices } from './DraftPatchNotice';
import './draft-notices.css';

type Live = NonNullable<ReturnType<typeof useWorkspaceData>>;

export function DraftNotices({ live }: { live: Live }) {
  const t = useUiText();
  const reduced = useReducedMotionConfig();
  const loading = live.attachmentStatus === 'loading';
  const [showLoading, setShowLoading] = useState(false);
  useEffect(() => {
    if (!loading) { setShowLoading(false); return; }
    const timer = window.setTimeout(() => setShowLoading(true), 250);
    return () => window.clearTimeout(timer);
  }, [loading]);

  const failed = live.attachmentStatus === 'failed';
  const files = failed || (loading && showLoading);
  const patches = useDraftPatchNotices(live);
  if (!files && !live.receipts.length && !live.composer.rejected?.length && !patches.length) return null;
  const check = async (pending: MessageAttempt, retry: boolean) => {
    try {
      const accepted = await live.checkDelivery(pending, retry);
      if (accepted !== undefined) live.report(accepted ? t('已确认送达') : t('暂未确认送达，可稍后再核对。'));
    } catch (error) {
      live.report(error instanceof Error && !(error instanceof TypeError || error instanceof DOMException)
        ? error.message : t('无法确认送达，请稍后再试。'));
    }
  };

  return <div className="draft-notices">
    {files && <div className="draft-notice">
      <span role="status">{failed ? t('附件列表未同步') : t('正在恢复附件…')}</span>
      {failed && <>
        <button type="button" onClick={live.reloadAttachments}>{t('重试')}</button>
        <button type="button" onClick={live.useShownAttachments}>
          {live.attachments.length ? t('仅用当前附件') : t('不带附件继续')}
        </button>
      </>}
    </div>}
    {live.receipts.map(pending => <DraftNotice key={pending.clientMessageId} reduced={!!reduced}
      label={t('送达待确认')} text={pending.fields.text}
      details={pending.fields.attachments.length
        ? t('原请求包含 {n} 个附件').replace('{n}', String(pending.fields.attachments.length)) : undefined}
      closeLabel={t('关闭提示，不撤回消息')} onClose={() => live.forgetAttempt(pending)} busy={!!live.checking}>
      <button type="button" disabled={!!live.checking} onClick={() => void check(pending, false)}>
        {live.checking === pending.clientMessageId ? t('核对中…') : t('核对送达')}
      </button>
      <button type="button" disabled={!!live.checking || live.isSending}
        title={t('先核对送达情况，未查到时再用原请求重试')} onClick={() => void check(pending, true)}>
        {t('原样重试')}
      </button>
    </DraftNotice>)}
    {live.composer.rejected?.map((rejected, index) => <DraftNotice key={'rejected-' + index} reduced={!!reduced}
      label={t('上条未发送')} text={rejected}
      closeLabel={t('丢弃这条未发送的原文')} onClose={() => live.composer.resolveRejection(rejected, index, false)}>
      <button type="button" onClick={event => {
        const field = event.currentTarget.closest('.chat-composer-frame')?.querySelector<HTMLTextAreaElement>('.chat-composer-input');
        live.composer.resolveRejection(rejected, index, true);
        field?.focus({ preventScroll: true });
      }}>
        {live.composer.text ? t('插入草稿开头') : t('恢复原文')}
      </button>
    </DraftNotice>)}
    {!!patches.length && <DraftPatchNotice items={patches} live={live} />}
  </div>;
}

function DraftNotice({ label, text, details, closeLabel, onClose, children, reduced, busy }: {
  label: string; text: string; details?: string; closeLabel: string; onClose(): void;
  children: React.ReactNode; reduced: boolean; busy?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  return <div aria-busy={busy}>
    <div className="draft-notice">
      <button type="button" className="draft-preview" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
        <span role="status">{label}</span>
        <ChevronDown size={13} aria-hidden />
        <bdi>{text}</bdi>
      </button>
      {children}
      <button type="button" title={closeLabel} aria-label={closeLabel} disabled={busy} onClick={onClose}>
        <X size={14} aria-hidden />
      </button>
    </div>
    <AnimatePresence initial={false}>
      {expanded && <motion.div style={{ overflow: 'hidden' }} initial={{ opacity: 0, height: 0 }}
        animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} transition={{ duration: reduced ? 0 : .16 }}>
        <div className="draft-original" tabIndex={0}>
          {details && <small>{details}</small>}
          <bdi>{text}</bdi>
        </div>
      </motion.div>}
    </AnimatePresence>
  </div>;
}
