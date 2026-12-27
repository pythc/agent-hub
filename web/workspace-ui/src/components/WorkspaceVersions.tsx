import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRightLeft, ChevronDown, Save } from 'lucide-react';
import { request, threadPath } from '../live/api';
import {
  combineVersions, startingPair, type CheckpointCompareProps, type FileChoice, type VersionPage, type WorkspaceSnapshot,
} from '../live/checkpoint-compare';
import { checkpointError } from '../live/checkpoint-history';
import { useUiText } from '../live/interfaceText';
import { uncertainDelivery } from '../live/message-attempt';
import { WorkspaceComparison } from './WorkspaceComparison';

type Props = CheckpointCompareProps & FileChoice & { page: VersionPage; path: string };
type Versions = { from: WorkspaceSnapshot; to: WorkspaceSnapshot };
type Control = keyof Versions | 'save' | 'older';

export function WorkspaceVersions(props: Props) {
  const { page, preview } = props;
  const t = useUiText();
  if (!page.canSave || !page.snapshots.length) return <p role="status" className="cp-feedback">
    {t('此工作区暂时无法使用文件快照。')}
  </p>;
  const here = page.snapshot === undefined ? preview.snapshot : page.snapshot ?? undefined;
  const versions = combineVersions(page.snapshots, here ? [here] : []);
  return <VersionPicker {...props} preview={{ ...preview, snapshot: here }} initial={versions} />;
}

function VersionPicker({ initial, preview, conversation, path, page, disabled, onFork, selective, setSelective }:
  Props & { initial: WorkspaceSnapshot[] }) {
  const t = useUiText();
  const [options, setOptions] = useState(initial);
  const [before, setBefore] = useState(page.before);
  const [pair, setPair] = useState<Versions>(() => startingPair(initial, preview.snapshot));
  const [problem, setProblem] = useState('');
  const [recovered, setRecovered] = useState(false);
  const [pending, setPending] = useState<'save' | 'older'>();
  const operation = useRef<string>();
  const active = useRef<AbortController>();
  const focus = useRef<Control>();
  const controls = useRef<Partial<Record<Control, HTMLElement | null>>>({});
  useEffect(() => () => active.current?.abort(), []);
  useLayoutEffect(() => {
    if (pending || !focus.current) return;
    // Disabling an in-flight button or replacing a version can send keyboard
    // focus to the document. The new pair has its own comparison controls.
    // Don't interrupt navigation if the reader already moved elsewhere.
    if (document.activeElement === document.body) {
      (controls.current[focus.current] ?? controls.current.from)?.focus({ preventScroll: true });
    }
    focus.current = undefined;
  }, [pending, pair]);
  const locked = !!disabled || !!pending;
  const { from, to } = pair;
  const swap = () => setPair({ from: to, to: from });

  const load = async (action: 'save' | 'older') => {
    if (locked || active.current) return;
    if (document.activeElement === controls.current[action]) focus.current = action;
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    setPending(action);
    setProblem('');
    try {
      if (action === 'save') {
        const replay = !!operation.current;
        operation.current ??= crypto.randomUUID();
        const saved = await request<WorkspaceSnapshot>(threadPath(conversation, '/checkpoints/versions'), {
          signal, method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ operationId: operation.current }),
        });
        if (signal.aborted) return;
        operation.current = undefined;
        setRecovered(replay);
        setOptions(combineVersions([saved], options));
        // Start with the user's latest edits. Keep the historical version
        // they chose as the source for the files they want to bring back.
        setPair({ from: saved, to });
      } else if (before) {
        const more = await request<VersionPage>(path + '&before=' + encodeURIComponent(before), { signal });
        if (signal.aborted) return;
        setOptions(combineVersions(options, more.snapshots));
        setBefore(more.before);
      }
    } catch (error) {
      if (!signal.aborted) {
        const unknown = action === 'save' && uncertainDelivery(error);
        if (action === 'save' && !unknown) operation.current = undefined;
        setProblem(unknown ? '保存结果尚未确认，请重试上次保存。' : checkpointError(error));
      }
    } finally {
      active.current = undefined;
      if (!signal.aborted) setPending(undefined);
    }
  };
  const kind = (version: WorkspaceSnapshot) => t(version.kind === 'initial' ? '初始副本' :
    version.point === preview.snapshot?.point ? '此处回复' : version.kind === 'manual' ? '手动保存' : '回复快照');
  const stamp = (version: WorkspaceSnapshot) => {
    if (version.kind === 'initial') return '';
    const at = new Date(version.at);
    return at.toLocaleString([], {
      year: at.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined,
      month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
    });
  };
  const label = (version: WorkspaceSnapshot) => [kind(version), stamp(version), version.version.slice(0, 6)].filter(Boolean).join(' · ');

  const selector = (field: keyof Versions) => {
    const value = pair[field];
    const title = t(field === 'from' ? '基准版本' : '目标版本');
    return <label className="cp-filter cpv-select" title={label(value)}>
      <span><small>{title}</small>{kind(value)}{value.at > 0 && <time>{stamp(value)}</time>}</span><ChevronDown size={13} />
      <select ref={node => { controls.current[field] = node; }} aria-label={title} disabled={locked} value={value.point} onChange={event => {
        const next = options.find(v => v.point === event.target.value);
        if (next) {
          if (document.activeElement === event.currentTarget) focus.current = field;
          if (next.point === pair[field === 'from' ? 'to' : 'from'].point) swap();
          else setPair({ ...pair, [field]: next });
        }
      }}>
        {options.map(row => <option key={row.point} value={row.point}>{label(row)}</option>)}
      </select>
    </label>;
  };
  const single = options.length < 2;
  return <WorkspaceComparison key={JSON.stringify([from.version, to.version].sort())}
    conversation={conversation} preview={preview} onFork={onFork} from={from} to={to}
    selective={selective} setSelective={setSelective}
    single={single} disabled={disabled} locked={locked}>
    <div className="cpv-actions">
      <span>{t(recovered ? '已核对上次保存。若又有编辑，请重新保存。'
        : preview.snapshot ? '只使用快照，后续编辑不会自动带入。' : '此处无快照。可另选版本或保存当前文件。')}</span>
      <button ref={node => { controls.current.save = node; }} className="cp-action" type="button" disabled={locked}
        onClick={() => void load('save')}>
        <Save size={14} />{t(pending === 'save' ? '正在保存…' : operation.current ? '重试上次保存' : '保存当前为基准')}
      </button>
    </div>
    {problem && <p className="cp-feedback" role="alert">{t(problem)}</p>}
    {!single && <div className="cpv-pair">
      {selector('from')}
      <button className="cp-action" type="button" aria-label={t('交换版本')} title={t('交换版本')}
        disabled={locked} onClick={swap}><ArrowRightLeft size={15} /></button>
      {selector('to')}
    </div>}
    {before && <button ref={node => { controls.current.older = node; }} className="cp-action cpv-more"
      type="button" disabled={locked} onClick={() => void load('older')}>
      {t(pending === 'older' ? '正在载入…' : '载入更早的版本')}
    </button>}
  </WorkspaceComparison>;
}
