import { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Download, FileCode2, GitFork, Handshake, MessageSquare, Package, SquareTerminal, UserRound } from 'lucide-react';
import type { CheckpointRecord } from '../data/harness';
import { threadPath } from '../live/api';
import { durationText } from '../live/call-summary';
import { useOpenCall } from '../live/call-view';
import type { CheckpointPreview, CheckpointWorkspace } from '../live/checkpoint-compare';
import { checkpointError, toolStatus, type ForkFromCheckpoint } from '../live/checkpoint-history';
import { useOpenDiff } from '../live/diff-navigation';
import { useOpenEvidence } from '../live/evidence-navigation';
import { useUiText } from '../live/interfaceText';
import { useCheckpointRead } from '../live/useCheckpoints';
import { CheckpointCompare } from './CheckpointCompare';

export const kinds = {
  user: [UserRound, '用户消息'], assistant: [MessageSquare, '助理回复'],
  tool: [SquareTerminal, '工具调用'], edit: [FileCode2, '文件改动'],
  delivery: [Package, '交付记录'], handoff: [Handshake, '任务交接'],
} as const;

export function tone(status?: ReturnType<typeof toolStatus>) {
  if (status === '失败' || status === '未获批准') return 'danger';
  if (status && status !== '成功') return 'warning';
}

export function Retry({ message, retry }: { message: string; retry: () => void }) {
  const t = useUiText();
  return <p className="cp-feedback" role="alert">
    <span>{t(message)}</span><button type="button" className="cp-action" onClick={retry}>{t('重试')}</button>
  </p>;
}

export function CheckpointDetail({ point, conversation, readOnly }: {
  point: CheckpointRecord; conversation: string; readOnly: boolean;
}) {
  const t = useUiText();
  const openCall = useOpenCall();
  const openDiff = useOpenDiff();
  const openEvidence = useOpenEvidence();
  const status = toolStatus(point);
  const receipt = point.tool?.receipt;
  const batch = point.nativeBatch;
  const canOpenCall = !readOnly && point.id.startsWith('t:');
  const links = readOnly ? [] : point.links ?? [];
  const linked = new Set(links.map(file => file.name));
  const text = point.files?.join(', ') === point.text || point.text === point.tool?.name ? '' : point.text;
  return <div className="cp-detail clean-scroll">
    <div className="cp-caption">
      <strong>{t(kinds[point.kind][1])}</strong>
      {point.speaker && <span className="roppo-name" dir="auto">{point.speaker}</span>}
      <time>{new Date(point.at).toLocaleString([], { hour12: false })}</time>
    </div>
    {point.tool && <div className="cp-call" data-batch={batch ? true : undefined}>
      <span data-tone={tone(status)}>{status && t(status)}</span>
      {point.duration != null && <span>{durationText(point.duration, t)}</span>}
      {batch && <span>{[
        batch.completed + ' ' + t('成功'), batch.failed + ' ' + t('失败'), batch.skipped + ' ' + t('跳过'),
      ].join(' · ')}</span>}
      {receipt && receipt.kind !== 'shell' && Number.isFinite(receipt.count) && <span>
        {t(receipt.kind === 'files' ? '{n} 个文件' : receipt.kind === 'matches' ? '{n} 条匹配' : '{n} 字节')
          .replace('{n}', receipt.count.toLocaleString())}
      </span>}
      <code dir="auto">{point.tool.name}</code>
      {(text || canOpenCall) && <div className="cp-call-link">
        {text && <span dir="auto">{text}</span>}
        {canOpenCall && <button className="cp-action" type="button"
          onClick={() => openCall({ conversationId: conversation, callId: point.id.slice(2) })}>
          {t('查看调用')} <ArrowUpRight size={12} />
        </button>}
      </div>}
    </div>}
    {!point.tool && text && <p className="cp-text" dir="auto">{text}</p>}
    {links.map(file => {
      const name = <span dir="auto">{file.name}</span>;
      if (file.kind === 'attachment') return <a key={file.id} className="cp-file"
        href={threadPath(conversation, '/attachments/' + encodeURIComponent(file.id))} download={file.name}>
        <Download size={13} />{name}<span>{t('下载附件')}</span></a>;
      return <button key={file.id} type="button" className="cp-file"
        onClick={() => file.kind === 'patch' ? openDiff({ conversation, patchId: file.id })
          : openEvidence({ conversationId: conversation, deliveryId: file.id })}>
        {file.kind === 'patch' ? <FileCode2 size={13} /> : <Package size={13} />}
        {name}<span>{file.kind === 'patch' ? t('查看改动') : t('查看交付')}</span><ArrowUpRight size={12} />
      </button>;
    })}
    {point.files?.filter(file => !linked.has(file)).map(file => <p className="cp-text" key={file} dir="auto">{file}</p>)}
  </div>;
}

export function ForkScope({ conversation, point, onFork, selectBranch, expanded, onExpandedChange, busy, setBusy, updating }: {
  conversation: string; point: string; onFork: ForkFromCheckpoint; selectBranch: (id: string) => void;
  expanded: boolean; onExpandedChange: (open: boolean) => void;
  busy: boolean; setBusy: (busy: boolean) => void; updating: boolean;
}) {
  const t = useUiText();
  const { data: preview, problem, retry } = useCheckpointRead<CheckpointPreview>(
    threadPath(conversation, '/checkpoints/preview?point=' + encodeURIComponent(point)), 90);
  const operation = useRef<AbortController>();
  const [problemFork, setProblem] = useState('');
  useEffect(() => () => operation.current?.abort(), []);
  const fork = async (workspace?: CheckpointWorkspace) => {
    if (busy || updating || !preview || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setBusy(true);
    setProblem('');
    try {
      await onFork(point, workspace, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) setProblem(checkpointError(error, 'fork'));
      if (workspace) throw error;
    } finally {
      operation.current = undefined;
      if (!controller.signal.aborted) setBusy(false);
    }
  };
  if (problem) return <Retry message={problem} retry={retry} />;
  const history = preview && t(preview.truncated ? '截至这里，仅继承最近 {n} 条记录' : '继承至此的 {n} 条记录')
    .replace('{n}', String(preview.count));
  const files = preview && t(preview.files === 'current' ? '复制分叉时的工作区文件' :
    preview.files === 'shared' ? '共用当前目录，文件改动双方可见' : '不恢复历史文件');
  return <>
    {preview && <CheckpointCompare conversation={conversation} point={point} preview={preview}
      onFork={fork} onSelectBranch={selectBranch} disabled={busy || updating}
      onExpandedChange={next => { setProblem(''); onExpandedChange(next); }} />}
    {problemFork && <p role="alert" className="cp-feedback">{t(problemFork)}</p>}
    {!expanded && <div className="cp-fork">
      <div className="cp-scope" role="status">
        {preview ? <>
          <span data-tone={preview.truncated ? 'warning' : undefined}>{history}</span>
          <span className="cp-workspace-scope"><span> · </span>{files}</span>
          <p>{t('原会话保留，已执行的外部操作不变。')}</p>
        </> : <span>{t('正在确认继承范围…')}</span>}
      </div>
      <button type="button" className="cp-primary" disabled={!preview || busy || updating} onClick={() => void fork()}>
        <GitFork size={14} />{t(busy ? '正在创建…' : '从这里新建助理')}
      </button>
    </div>}
  </>;
}
