import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, FileClock, GitCompare, RefreshCw } from 'lucide-react';
import { threadPath } from '../live/api';
import type { CheckpointCompareProps, VersionPage } from '../live/checkpoint-compare';
import { useUiText } from '../live/interfaceText';
import { useCheckpointRead } from '../live/useCheckpoints';
import { BranchCompare } from './BranchCompare';
import { WorkspaceVersions } from './WorkspaceVersions';
import './checkpoint-compare.css';

type Mode = 'files' | 'branches';

export function CheckpointCompare(props: CheckpointCompareProps) {
  const { conversation, point, preview, disabled, onExpandedChange } = props;
  const t = useUiText();
  const [mode, setMode] = useState<Mode>();
  const [pair, setPair] = useState<[string, string]>();
  const [selective, setSelective] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const refresh = useRef<HTMLButtonElement>(null);
  const files = useRef<HTMLButtonElement>(null);
  const branches = useRef<HTMLButtonElement>(null);
  const previous = useRef<Mode>();
  const path = threadPath(conversation, '/checkpoints/versions?point=' + encodeURIComponent(point));
  const { data, problem, retry } = useCheckpointRead<VersionPage>(mode ? path : undefined);

  useLayoutEffect(() => {
    if (mode) back.current?.focus({ preventScroll: true });
    else if (previous.current) (previous.current === 'files' ? files : branches).current?.focus({ preventScroll: true });
    previous.current = mode;
  }, [mode]);
  const change = (next?: Mode) => {
    if (disabled) return;
    if (next) retry();
    setSelective(false);
    setMode(next);
    onExpandedChange?.(!!next);
  };

  if (!preview.comparisons) return null;
  if (!mode) return <div className="cpv-options">
    {preview.canSave && <button type="button" className="cp-action" ref={files} disabled={disabled}
      onClick={() => change('files')}>
      <FileClock size={14} />{t('文件版本')}
      <span>{t(preview.snapshot ? '此处有快照' : '此处无快照')}</span>
    </button>}
    {!!preview.branchCount && <button type="button" className="cp-action" ref={branches} disabled={disabled}
      onClick={() => change('branches')}>
      <GitCompare size={14} />{t('分支对比')}<span>{preview.branchCount}</span>
    </button>}
  </div>;

  const title = t(mode === 'files' ? '文件版本' : '分支对比');
  return <div className="cpv-pane" aria-label={title} role="region">
    <div className="cpv-heading">
      <button type="button" className="cp-action" disabled={disabled} ref={back} onClick={() => change()} aria-label={t('检查点')}>
        <ChevronLeft size={15} /><span>{t('检查点')}</span>
      </button>
      <strong>{title}</strong>
      <button ref={refresh} type="button" className="cp-action" disabled={disabled} aria-disabled={disabled || (!data && !problem)}
        onClick={() => { if (data || problem) retry(); }} aria-label={t('刷新')} title={t('刷新')}><RefreshCw size={13} /></button>
    </div>
    {problem ? <p role="alert" className="cp-feedback">{t(problem)}
      <button type="button" className="cp-action" onClick={() => { refresh.current?.focus(); retry(); }}>{t('重试')}</button>
    </p> : !data ? <p role="status" className="cp-feedback">{t('正在载入…')}</p>
      : mode === 'files' ? <WorkspaceVersions {...props} page={data} path={path}
        selective={selective} setSelective={setSelective} />
      : <BranchCompare {...props} branches={data.branches} selected={pair} onPair={setPair} />}
  </div>;
}
