import { useEffect, useState } from 'react';
import { ChevronDown, ChevronRight, RefreshCw, Terminal } from 'lucide-react';
import { commandRunning, type CommandOutcome } from '../../../shared/task-center';
import { request, threadPath } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { useOpenCall, useReviewActive } from '../live/review-navigation';
import { workLabel, workTime } from '../live/task-center';

export function CommandState({ job }: { job: CommandOutcome }) {
  const t = useUiText();
  return <span className="rp-command-state" data-state={job.state} aria-live="polite">
    {t(job.state === 'starting' ? '正在启动' : workLabel(job.state))}
    {job.exitCode !== undefined && ' · ' + t('退出码 {n}').replace('{n}', String(job.exitCode))}
  </span>;
}

export function CommandLinks({ commands, conversationId, runId }: {
  commands: CommandOutcome[]; conversationId: string; runId: string;
}) {
  const t = useUiText();
  const open = useOpenCall();
  const [expanded, setExpanded] = useState(false);
  return <>
    {commands.slice(0, expanded ? undefined : 4).map(job =>
      <button key={job.callId} type="button" onClick={() => open({ conversationId, runId, callId: job.callId })}>
        <Terminal size={16} aria-hidden />
        <span>{t(job.background ? '后台命令' : '命令任务')}
          {' · ' + workTime(job.calledAt, true, true)}</span>
        <small><CommandState job={job} /></small><ChevronRight size={15} aria-hidden />
      </button>)}
    {commands.length > 4 && <button type="button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <span>{expanded ? t('收起命令记录') : t('查看其余 {n} 条命令记录').replace('{n}', String(commands.length - 4))}</span>
    </button>}
  </>;
}

type OutputPage = { id: string; output: string; offset: number; nextOffset: number | null; error?: string };

// This is an explicit read of the original, separately authorized workbench job.
// Keep only one page in memory and drop it on collapse, Back or visibility loss.
function JobOutput({ conversationId, callId, id, live }: { conversationId: string; callId: string; id: string; live: boolean }) {
  const t = useUiText();
  const [offsets, setOffsets] = useState([0]);
  const [page, setPage] = useState<OutputPage | null>();
  const [refresh, setRefresh] = useState(0);
  const offset = offsets[offsets.length - 1]!;
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ callId, jobId: id, offset: String(offset) });
    setPage(undefined);
    request<{ selected?: OutputPage }>(threadPath(conversationId, '/workbench/jobs?' + query),
      { signal: controller.signal, cache: 'no-store' }).then(({ selected }) => {
      if (controller.signal.aborted) return;
      setPage(selected?.id === id && selected.offset === offset ? selected : null);
    }).catch(() => { if (!controller.signal.aborted) setPage(null); });
    return () => controller.abort();
  }, [conversationId, callId, id, offset, refresh, live]);
  const next = page?.nextOffset;
  return <div className="rp-job-output">
    {page === undefined ? <p role="status">{t('正在加载…')}</p>
      : !page ? <p role="status">{t('暂时无法读取命令输出。')}</p>
      : <>
        {page.error && <p className="rp-call-note">{page.error}</p>}
        {page.output ? <pre tabIndex={0} className="clean-scroll" aria-label={t('命令输出')} dir="auto">{page.output}</pre>
          : !page.error && <p>{t(live ? '尚无输出' : '没有输出')}</p>}
      </>}
    <div className="rp-job-controls">
      {offsets.length > 1 && <button type="button" className="rp-call-inline" disabled={page === undefined}
        onClick={() => setOffsets(values => values.slice(0, -1))}>{t('上一段输出')}</button>}
      {next != null && next > offset && <button type="button" className="rp-call-inline"
        onClick={() => setOffsets(values => [...values, next])}>{t('下一段输出')}</button>}
      {(live || page === null) && <button type="button" className="rp-call-inline" disabled={page === undefined}
        onClick={() => setRefresh(value => value + 1)}><RefreshCw size={13} aria-hidden />{t('刷新输出')}</button>}
    </div>
  </div>;
}

export function CommandOutput({ conversationId, id, job }: { conversationId: string; id: string; job: CommandOutcome }) {
  const t = useUiText();
  const active = useReviewActive();
  const [expanded, setExpanded] = useState(false);
  return <section className="rp-call-command">
    <button type="button" className="rp-call-inline" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
      <ChevronDown size={14} aria-hidden />{t(expanded ? '收起命令输出' : '查看命令输出')}
    </button>
    {active && expanded && <JobOutput conversationId={conversationId} callId={job.callId} id={id} live={commandRunning(job)} />}
  </section>;
}
