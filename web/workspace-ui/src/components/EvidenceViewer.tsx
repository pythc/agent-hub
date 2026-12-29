import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight, ArrowUpRight, ClipboardList, Download, Eye, EyeOff, FileDiff, FileText, GitCompare,
  History, ListTree, MessageSquare, RotateCcw,
} from 'lucide-react';
import type { DeliveryComparison, DeliveryEvidence, DeliveryVersion } from '../../../shared/delivery-evidence';
import { request, threadPath, WorkspaceRequestError } from '../live/api';
import { useOpenCall } from '../live/call-view';
import { useOpenEvidence, type EvidenceTarget } from '../live/evidence-navigation';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { sizeLabel } from '../live/projection';
import { useReviewActive, useReviewBack } from '../live/review-navigation';
import { useOpenTasks } from '../live/task-navigation';
import { EvidencePreview, supportsPreview } from './EvidencePreview';
import { EvidenceCoverage, EvidenceVerification } from './EvidenceVerification';
import { PatchBody } from './PatchBody';
import { CopyButton } from './preserved/CopyButton';
import './evidence-viewer.css';

interface ViewerProps {
  target: EvidenceTarget;
  onSelectConversation: (id: string, messageId?: string) => void;
  onOpenChanges: (target: { conversationId: string; runId?: string; patchId?: string }) => void;
  onClose: () => void;
}
type Format = (timestamp: number) => string;

function useReceipt<T>(path: string) {
  const active = useReviewActive();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ path: string; data?: T; problem?: string }>();
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    request<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ path, data });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const missing = error instanceof WorkspaceRequestError && [403, 404, 410].includes(error.status);
      setState({ path, problem: missing ? '文件不可用或已无权查看。' : '暂时无法读取，请重试。' });
    });
    return () => controller.abort();
  }, [path, attempt, active]);
  return { ...(state?.path === path ? state : {}), retry: () => { setState(undefined); setAttempt(n => n + 1); } };
}

function Notice({ problem, retry }: { problem?: string; retry: () => void }) {
  const t = useUiText();
  return <div className="evidence-notice" role="status">
    {t(problem ?? '正在读取记录…')}
    {problem && <button className="evidence-action" type="button" onClick={retry}>
      <RotateCcw size={14} />{t('重试')}
    </button>}
  </div>;
}

const originText = { assistant: '助理交付', worker: '成员交付', document: '文档编辑结果', retained: '再次交付' };
const inputText = { supplied: '本轮提供', document: '编辑前版本', retained: '原始交付', worker: '成员已获取' };

function Receipt({ data, target, format, onOpenChanges, onSelectConversation }: ViewerProps & {
  data: DeliveryEvidence; format: Format;
}) {
  const t = useUiText();
  const open = useOpenEvidence();
  const calls = useOpenCall();
  const tasks = useOpenTasks();
  const { origin, version, inputs } = data;
  const { conversationId } = target;
  const turn = { conversationId, runId: origin.runId };
  return <>
    <section className="evidence-section">
      <h3>{t('交付来源')}</h3>
      <p className="evidence-actor">
        {version.speaker || t(originText[origin.mode])}
        {origin.handoffTo && <><ArrowRight size={14} />{origin.handoffTo}</>}
        {origin.call && <code>{origin.call.name}</code>}
      </p>
      {origin.schedule && <p className="evidence-note" title={origin.schedule.id}>
        {t('定时执行')} · {origin.schedule.name} · <time>{format(origin.schedule.at)}</time>
      </p>}
      <div className="evidence-actions">
        <button type="button" className="evidence-action" onClick={() => onSelectConversation(conversationId, origin.messageId)}>
          <MessageSquare size={14} />{t('定位消息')}
        </button>
        {(!origin.schedule || origin.call) && <button type="button" className="evidence-action"
          onClick={() => calls({ conversationId, runId: origin.schedule ? undefined : origin.runId, callId: origin.call?.id })}>
          <ListTree size={14} />{t(origin.call ? '来源调用' : '本轮调用')}
        </button>}
        {origin.changes && <button type="button" className="evidence-action" onClick={() => onOpenChanges(turn)}>
          <FileDiff size={14} />{t('本轮改动')}
        </button>}
        <button type="button" className="evidence-action" onClick={() => tasks({ ...turn, taskId: origin.taskId })}>
          <ClipboardList size={14} />{t(origin.taskId ? '来源任务' : origin.schedule ? '本次执行' : '本轮任务')}
        </button>
      </div>
    </section>
    {inputs.length > 0 && <section className="evidence-section">
      <h3>{t('相关文件')}</h3>
      {inputs.map((input, index) => {
        const { attachmentId, deliveryId } = input;
        const label = <><FileText size={15} /><span>{input.name}</span>
          <small>{t(inputText[input.kind])} · {sizeLabel(input.size)}</small></>;
        return deliveryId
          ? <button key={deliveryId} type="button" className="evidence-input" title={t('查看来源 {name}').replace('{name}', () => input.name)}
            onClick={() => open({ conversationId, deliveryId })}>{label}<ArrowUpRight size={14} /></button>
          : attachmentId ? <a key={attachmentId} className="evidence-input" download={input.name} title={t('下载原始附件')}
            href={threadPath(conversationId, '/attachments/' + encodeURIComponent(attachmentId) + '/versions/' + input.sha256)}>
            {label}<Download size={14} /></a>
          : <div className="evidence-input" key={index}>{label}
            <CopyButton value={input.sha256} label={t('复制完整 SHA-256')} className="evidence-icon" />
          </div>;
      })}
      {inputs.some(input => input.kind === 'supplied') && <p className="evidence-note">
        {t('本轮提供的附件可能只用于参考。')}
      </p>}
    </section>}
    <EvidenceVerification data={data} format={format} />
  </>;
}

const comparisonText = {
  same: '这两份文件的内容完全一致。',
  retained: '原文件需要重新检查访问权限。请分别下载后对比。',
  binary: '这两份文件的内容不同。非 UTF-8 文本请下载后对比。',
  large: '文件超过 256 KB 或差异较多，请下载后对比。',
  unavailable: '无法核对其中一份副本，未进行对比。',
};

function Comparison({ path, format, dismiss }: { path: string; format: Format; dismiss: () => void }) {
  const t = useUiText();
  const result = useReceipt<DeliveryComparison>(path);
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('article')?.scrollTo(0, 0);
    heading.current?.closest('.evidence-view')?.scrollTo(0, 0);
  }, [path]);
  const compare = result.data;
  return <section className="evidence-section evidence-difference">
    <div className="evidence-line">
      <h3 ref={heading} tabIndex={-1}>{t('版本对比')}</h3>
      <button type="button" className="evidence-action" onClick={dismiss}>{t('结束对比')}</button>
    </div>
    {!compare ? <Notice {...result} /> : <>
      <div className="evidence-pair">
        {[compare.from, compare.to].map((item, index) => <div key={item.id}>
          <span>{t(index ? '较新' : '较早')}</span>
          <time>{format(item.createdAt)}</time>
          <span>{sizeLabel(item.size)}</span>
          <code title={item.sha256}>{item.sha256?.slice(0, 8)}</code>
        </div>)}
      </div>
      {(compare.from.relation === 'name' || compare.to.relation === 'name') &&
        <p className="evidence-note">{t('仅文件名相同，未确认来源路径相同。')}</p>}
      {compare.kind === 'text' ? <PatchBody text={compare.patch!} /> :
        <p role="status">{t(comparisonText[compare.kind])}</p>}
    </>}
  </section>;
}

function VersionList({ data, target, path, format, comparison, onCompare }: {
  data: DeliveryEvidence; target: EvidenceTarget; path: string; format: Format; comparison?: string;
  onCompare: (item: DeliveryVersion, button: HTMLButtonElement) => void;
}) {
  const t = useUiText();
  const active = useReviewActive();
  const open = useOpenEvidence();
  const [pages, setPages] = useState<Pick<DeliveryEvidence, 'history' | 'before'>[]>([data]);
  const [depth, setDepth] = useState(1);
  const [failed, setFailed] = useState(false);
  const version = data.version;
  const cursor = pages.at(-1)?.before;
  const busy = pages[0] !== data || pages.length < depth;
  useEffect(() => {
    if (!active || !busy) return;
    const controller = new AbortController();
    // On Back, recheck each previously visible page in order. Updating once
    // keeps the focused row and scroll position while dropping withdrawn files.
    const next = pages[0] === data ? [...pages] : [data];
    async function load() {
      let error = false;
      try {
        while (next.length < depth && !controller.signal.aborted) {
          const before = next.at(-1)?.before;
          if (!before) break;
          const page = await request<DeliveryEvidence>(path + '?before=' + encodeURIComponent(before), {
            signal: controller.signal,
          });
          if (page.version.id !== data.version.id) { error = true; break; }
          next.push({ history: page.history, before: page.before });
        }
      } catch { error = true; }
      if (controller.signal.aborted) return;
      setPages(next);
      setDepth(next.length);
      setFailed(error);
    }
    void load();
    return () => controller.abort();
  }, [active, busy, data, depth, pages, path]);
  const versions = pages.flatMap(page => page.history);
  if (!versions.some(file => file.id === version.id)) versions.unshift(version);
  return <aside className="evidence-history clean-scroll" aria-label={t('同名交付')}>
    <h3><History size={15} />{t('同名交付')}</h3>
    <ol>
      {versions.map(item => {
        const current = item.id === version.id;
        const date = format(item.createdAt);
        const displayed = item.sha256 ?? (current ? version.sha256 : undefined);
        const relation = t(current ? '当前查看' : item.relation === 'path' ? '同一路径' : '仅同名');
        const label = t('对比 {time} 和当前版本').replace('{time}', date + ' · ' + (displayed ?? item.id).slice(0, 8));
        return <li key={item.id} data-current={current || undefined} data-compare={item.id === comparison || undefined}>
          <button type="button" className="evidence-version" aria-current={current || undefined}
            disabled={current} onClick={() => open({ ...target, deliveryId: item.id })}>
            <time>{date}</time>
            <span>{relation} · {sizeLabel(item.size)}</span>
            <span>{item.speaker}{item.speaker && displayed && ' · '}<code>{displayed?.slice(0, 8)}</code></span>
          </button>
          {!current && <button type="button" className="evidence-compare evidence-action"
            title={label} aria-label={label} aria-pressed={item.id === comparison}
            onClick={e => onCompare(item, e.currentTarget)}><GitCompare size={14} />{t('对比')}</button>}
        </li>;
      })}
    </ol>
    {failed && !busy && <p className="evidence-note" role="alert">{t('暂时无法读取，请重试。')}</p>}
    {cursor && <button type="button" className="evidence-action" disabled={busy} onClick={() => setDepth(value => value + 1)}>
      {t(busy ? '正在读取记录…' : failed ? '重试' : '更早的交付')}
    </button>}
  </aside>;
}

function FileHistory(props: ViewerProps) {
  const { target } = props;
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const format = useMemo(() => new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).format, [language]);
  const url = threadPath(target.conversationId, '/deliveries/' + encodeURIComponent(target.deliveryId));
  const path = url + '/evidence';
  const result = useReceipt<DeliveryEvidence>(path);
  const back = useRef<HTMLButtonElement>();
  const [page, setPage] = useState<{ compare: string } | 'preview'>();
  const comparison = page && page !== 'preview' ? page.compare : undefined;
  const preview = page === 'preview';
  const previewLabel = t(preview ? '结束预览' : '预览此版本');
  const dismiss = () => {
    setPage(undefined);
    back.current?.focus();
  };
  useReviewBack(page ? dismiss : undefined);
  if (!result.data) return <Notice {...result} />;
  const data = result.data;
  const file = data.version;
  const history = data.history.length > 1 || data.before || data.history[0]?.id !== file.id;
  const available = !['missing', 'mismatch'].includes(file.integrity);
  return <div className="evidence-view clean-scroll" data-history={history ? true : undefined}>
    <article className="evidence-content clean-scroll">
      <header>
        <div className="evidence-line">
          <h3>{file.name}</h3>
          {available && <div className="evidence-controls">
            {supportsPreview(file) && <button type="button" className="evidence-action evidence-preview-toggle"
              title={previewLabel} aria-label={previewLabel} aria-pressed={preview}
              onClick={event => {
                back.current = event.currentTarget;
                setPage(preview ? undefined : 'preview');
              }}>
              {preview ? <EyeOff size={15} /> : <Eye size={15} />}<span>{t(preview ? '结束预览' : '预览')}</span>
            </button>}
            <a href={url} className="evidence-download" download={file.name}>
              <Download size={14} />{t('下载此版本')}
            </a>
          </div>}
        </div>
        <p>{sizeLabel(file.size)} · <time>{format(file.createdAt)}</time></p>
        <p className="evidence-note">{t(file.integrity === 'retained'
          ? '此链接保留交付时的摘要，不会自动换成新版本。'
          : '交付时保存的副本，不随工作区修改。')}</p>
        <EvidenceCoverage coverage={data.reviews.coverage} conversationId={target.conversationId} />
      </header>
      {comparison
        ? <Comparison key={comparison} path={path + '?compare=' + encodeURIComponent(comparison)}
          format={format} dismiss={dismiss} />
        : preview && available && supportsPreview(file) ? <EvidencePreview file={file} url={url} />
          : <Receipt {...props} data={data} format={format} />}
    </article>
    {history && <VersionList data={data} target={target} path={path} format={format}
      comparison={comparison} onCompare={(item, button) => {
        back.current = button;
        if (comparison === item.id) dismiss();
        else setPage({ compare: item.id });
      }} />}
  </div>;
}

export function EvidenceViewer(props: ViewerProps) {
  return <FileHistory key={props.target.conversationId + '/' + props.target.deliveryId} {...props} />;
}
