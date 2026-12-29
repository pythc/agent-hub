import React, { useEffect, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Quote, RefreshCw } from 'lucide-react';
import { request, threadPath } from '../../live/api';
import { Action, quote, useLabels } from './controls';
import type { Insert } from './Panels';

type Job = { id: string; command?: string; state: string; exitCode?: number; createdAt: number };
type History = {
  jobs: Job[];
  hasMore: boolean;
  selected?: Job & { output?: string; error?: string; nextOffset?: number };
};

export function Jobs({ thread, insert, back }: { thread: string; insert: Insert; back: () => void }) {
  const t = useLabels();
  const [page, setPage] = useState(0);
  const [id, select] = useState('');
  const [offsets, setOffsets] = useState([0]);
  const [retry, reload] = useState(0);
  const [history, setHistory] = useState<History>();
  const [error, report] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ page: String(page), offset: String(offsets.at(-1)) });
    if (id) query.set('jobId', id);
    report('');
    setHistory(undefined);
    request<History>(threadPath(thread, '/workbench/jobs?') + query, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setHistory(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) report(e.message);
      });
    return () => controller.abort();
  }, [thread, page, id, offsets, retry]);
  const job = history?.selected;
  const output = [job?.output, job?.error].filter(Boolean).join('\n');
  const flip = (delta: number) => {
    setPage(page + delta);
    select('');
    setOffsets([0]);
  };
  return (
    <>
      <div className="wb-bar">
        <Action label={t('返回终端', 'Back to terminal')} onClick={back}>
          <ArrowLeft />
        </Action>
        <strong className="wb-grow">{t('Agent 命令历史', 'Agent commands')}</strong>
        <Action label={t('刷新', 'Refresh')} onClick={() => reload(retry + 1)}>
          <RefreshCw style={{ rotate: retry * 360 + 'deg' }} />
        </Action>
        <Action label={t('上一页', 'Previous page')} disabled={!page} onClick={() => flip(-1)}>
          <ChevronLeft />
        </Action>
        {page + 1}
        <Action label={t('下一页', 'Next page')} disabled={!history?.hasMore} onClick={() => flip(1)}>
          <ChevronRight />
        </Action>
      </div>
      {error || !history?.jobs.length ? (
        <div className="wb-empty">{error || (history ? t('还没有命令记录', 'No commands yet') : '…')}</div>
      ) : (
        <>
          <div className="wb-jobs">
            {history.jobs.map((row) => (
              <button
                key={row.id}
                title={row.command}
                aria-pressed={row.id === job?.id}
                onClick={() => {
                  select(row.id);
                  setOffsets([0]);
                }}
              >
                <code className="wb-grow">{row.command}</code>
                <small>{row.exitCode ?? row.state}</small>
              </button>
            ))}
          </div>
          {job && (
            <>
              <div className="wb-bar">
                <span className="wb-grow">{new Date(job.createdAt).toLocaleString()}</span>
                <Action
                  label={t('上一段', 'Previous output')}
                  disabled={offsets.length === 1}
                  onClick={() => setOffsets(offsets.slice(0, -1))}
                >
                  <ChevronLeft />
                </Action>
                <Action
                  label={t('下一段', 'Next output')}
                  disabled={!job.nextOffset || job.nextOffset <= offsets.at(-1)!}
                  onClick={() => {
                    select(job.id);
                    setOffsets([...offsets, job.nextOffset!]);
                  }}
                >
                  <ChevronRight />
                </Action>
                <Action
                  label={t('引用此段输出', 'Quote output')}
                  disabled={!output}
                  onClick={() => insert(quote((job.command ?? '').slice(0, 160), output.slice(0, 4096)))}
                >
                  <Quote />
                </Action>
              </div>
              <pre className="wb-output">
                {job.command}
                {'\n\n'}
                {output}
              </pre>
            </>
          )}
        </>
      )}
    </>
  );
}
