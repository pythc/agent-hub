import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlignJustify, ArrowUpRight, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight,
  Circle, Columns2, Download, FileDiff, GitFork, RefreshCw, Search, X,
} from 'lucide-react';
import type { PatchHunk, WorkerFilePatch } from '../../../../src/worker-patch.ts';
import type { FileDiffSummary } from '../data/harness';
import { useWorkspaceData } from '../live/WorkspaceData';
import { preferences } from '../live/api';
import { type DiffTarget, useDiffTarget, useOpenDiff } from '../live/diff-navigation';
import { useUiText } from '../live/interfaceText';
import { patchGroups, patchReference, usePatchDetail, usePatchHistory, type PatchVersion } from '../live/patch-history';
import type { PatchLine, PatchPosition } from '../live/patch-view';
import { draftMatch, type DraftPatch, type PatchSource } from '../live/draft-patches';
import { PatchBody, PatchExcerpt } from './PatchBody';
import { PatchReferenceNotice, type FollowedEdit } from './PatchReferenceNotice';
import { CopyButton } from './preserved/CopyButton';
import { RoppoSegmented } from './ui/RoppoPrimitives';
import './file-changes.css';

type Translator = ReturnType<typeof useUiText>;
const stamp = (at: number) => {
  const d = new Date(at);
  const year = d.getFullYear() === new Date().getFullYear() ? '' : d.getFullYear() + '/';
  return year + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.toTimeString().slice(0, 8);
};
const labels = { added: '新增文件', removed: '已删除文件', renamed: '已重命名', copied: '已复制文件', mode: '权限变化' };
const versionsLabel = (t: Translator, n: number) => n === 1 ? t('1 次编辑') : t('{n} 次编辑').replace('{n}', String(n));
const filesLabel = (t: Translator, n: number) => n === 1 ? t('1 个文件') : t('{n} 个文件').replace('{n}', String(n));

function Counts({ change }: { change: Pick<WorkerFilePatch, 'added' | 'removed' | 'binary' | 'change'> }) {
  const t = useUiText();
  if (change.binary) return <span className="rp-changes__muted">{t('二进制')}</span>;
  if (change.added == null || change.removed == null || (!change.added && !change.removed && change.change)) return null;
  return <span className="rp-changes__counts"><span>+{change.added}</span><span>-{change.removed}</span></span>;
}

function Path({ file }: { file: Pick<WorkerFilePatch, 'path' | 'previousPath'> }) {
  return <span className="rp-changes__path" title={file.previousPath ? file.previousPath+' → '+file.path : file.path}>
    <bdi>{file.previousPath && <>{file.previousPath} → </>}{file.path}</bdi>
  </span>;
}

export function InlineChanges({ changes, runId, expanded }: {
  changes: WorkerFilePatch[];
  runId: string;
  expanded: boolean;
}) {
  const t = useUiText(), open = useOpenDiff();
  const [shown, setShown] = useState(expanded);
  const first = changes[0];
  const inspect = (file: WorkerFilePatch) => open(file.id ? { patchId: file.id } : { path: file.path, runId });
  const files = new Set(changes.map(change => change.path));
  const latest = changes.at(-1)!;
  const view = shown && changes.length === 1 && latest.truncated !== false
    ? (latest.hunkCount ?? 0) > 1 ? t('查看全部 {n} 处').replace('{n}', String(latest.hunkCount)) : t('查看完整改动')
    : t('查看改动');
  return <div className="rp-inline-changes">
    <div className="rp-inline-changes__header">
      <button type="button" aria-expanded={shown} onClick={() => setShown(!shown)}>
        <ChevronRight className="rp-changes__arrow" size={13} />
        <FileDiff size={14} />
        {files.size === 1 ? <Path file={latest} /> : <span>{filesLabel(t, files.size)}</span>}
        {changes.length === 1 ? <Counts change={first} /> :
          <span className="rp-changes__muted">{versionsLabel(t, changes.length)}</span>}
      </button>
      <button type="button" title={t('查看完整改动')} aria-label={t('查看完整改动')}
        onClick={() => files.size === 1 ? inspect(latest) : open({ runId })}>
        {view} <ArrowUpRight size={13} />
      </button>
    </div>
    {shown && <div className="rp-inline-changes__body">
      {changes.slice(-3).map((change, i) => <div key={change.id ?? i}>
        {(changes.length > 1 || !change.hunks.length) && <button type="button" className="rp-inline-changes__version" onClick={() => inspect(change)}>
          {changes.length > 1 && <><Path file={change} /><Counts change={change} /></>}
          <span>{change.hunks.length
            ? (change.truncated === false ? t('查看完整改动') : t('片段预览，查看完整改动'))
            : change.binary ? t('二进制文件') : change.change ? t(labels[change.change]) : t('查看完整改动')}</span>
        </button>}
        {change.hunks[0] && <PatchExcerpt hunk={change.hunks[0]} />}
      </div>)}
      {changes.length > 3 && <button type="button" className="rp-changes__link" onClick={() => open({ runId })}>
        {t('查看本轮全部改动')}</button>}
    </div>}
  </div>;
}

function Picker({ label, value, display, children, onPick }: {
  label: string; value: string; display: string; children: ReactNode; onPick: (id: string) => void;
}) {
  return <label className="rp-changes__picker" title={label}>
    <span>{display}</span><ChevronDown size={13} />
    <select aria-label={label} value={value} onChange={e => onPick(e.target.value)}>{children}</select>
  </label>;
}

function VersionPicker({ versions, selected, onPick }: {
  versions: PatchVersion[]; selected: PatchVersion; onPick: (id: string) => void;
}) {
  const t = useUiText(), i = versions.indexOf(selected);
  const label = (v: PatchVersion, index: number) =>
    (versions.length > 1 ? (versions.length-index)+' / '+versions.length+' · ' : '') + stamp(v.at) + (v.author ? ' · '+v.author : '');
  if (versions.length === 1) return <span className="rp-changes__time" title={label(selected, i)}>{label(selected, i)}</span>;
  return <div className="rp-changes__versions">
    <button type="button" aria-label={t('上一版本')} title={t('上一版本')} disabled={i === versions.length - 1}
      onClick={() => onPick(versions[i+1].id)}><ChevronLeft size={14} /></button>
    <Picker label={t('选择版本')} display={label(selected, i)} value={selected.id} onPick={onPick}>
      {versions.map((v, n) => <option key={v.id} value={v.id}>{label(v, n)} · {v.id.slice(0, 8)}</option>)}
    </Picker>
    <button type="button" aria-label={t('下一版本')} title={t('下一版本')} disabled={!i}
      onClick={() => onPick(versions[i-1].id)}><ChevronRight size={14} /></button>
  </div>;
}

export type InsertReference = (value: string, source?: PatchSource, replace?: DraftPatch) => void;
function VersionBody({ conversation, selected, versions, onPick, net, through, position, draftHref, split, reviewed, mark, insert, onHistory }: {
  conversation: string; selected: PatchVersion; versions: PatchVersion[]; onPick: (id: string) => void;
  net: boolean; through: boolean; position?: PatchPosition; draftHref?: string; split: boolean;
  reviewed: boolean; mark: () => void; insert: InsertReference; onHistory: () => void;
}) {
  const t = useUiText(), live = useWorkspaceData();
  const { detail, retry, download } = usePatchDetail(conversation, selected, net, through);
  const latest = detail && detail.state !== 'error' && detail.latest;
  const update = draftHref && live?.current?.conversation.id === conversation
    ? draftMatch(live.composer, draftHref, {
        origin: { patchId: selected.id, net, position }, path: selected.path, scope: selected.scope,
      }, live.current.messages, live.current.hasMore) : undefined;
  const reference = (hunk?: PatchHunk, index?: number, line?: PatchLine, replace?: DraftPatch) => {
    const version = latest ? { ...selected, id: latest } : selected;
    const position = index == null ? undefined : { hunk: index, line };
    const since = Math.max(Number(version.cursor.split(':')[0]), live?.selectedRow?.sequence ?? 0);
    insert(patchReference(version, t, hunk, index, net, line), {
      origin: { patchId: version.id, net, position }, path: version.path, scope: version.scope, since,
    }, replace);
  };
  const missing = detail?.state === 'unavailable' && detail.reason === 'missing';
  const label = reviewed ? t('取消已看') : t('标记已看');
  const reasons = {
    lineage: '编辑内容不连续，无法可靠计算净变化。',
    metadata: '包含二进制、文件属性或路径变化，请逐次查看。',
    large: net ? '本轮改动较大，请逐次查看原补丁。' : '改动超出预览范围，请下载完整补丁。',
    missing: '原补丁已不可用。',
  };
  return <div className="rp-change-file__body">
    <div className="rp-change-file__tools" data-net={net || undefined}>
      {net ? <>
        <span className="rp-changes__time">{detail && detail.state !== 'error' && detail.count
          ? versionsLabel(t, detail.count) : t('本轮净变化')}</span>
        {detail?.state === 'changed' && <Counts change={detail} />}
      </> : <VersionPicker selected={selected} versions={versions} onPick={onPick} />}
      <div className="rp-change-file__actions">
        {!net && <button type="button" aria-label={label} aria-pressed={reviewed} title={label}
          onClick={mark} disabled={!detail || detail.state === 'error' || missing}>
          {reviewed ? <CheckCircle2 size={15} /> : <Circle size={15} />}
        </button>}
        {detail?.state === 'changed' && <CopyButton className="rp-changes__copy"
          label={net ? t('复制净变化') : t('复制 Unified Patch')} value={detail.text} />}
        {!net && !missing && <a href={download} download aria-label={t('下载完整补丁')} title={t('下载完整补丁')}><Download size={14} /></a>}
        {!net && live && 'openCheckpoint' in live && typeof live.openCheckpoint === 'function' &&
          <button type="button" aria-label={t('定位检查点')} title={t('定位检查点')}
            onClick={() => { if (typeof live.openCheckpoint === 'function') live.openCheckpoint({ conversation, point: 'm:'+selected.messageId }); }}>
            <GitFork size={14} />
          </button>}
        {detail?.state === 'changed' && <button type="button" className="rp-change-file__quote"
          onClick={() => reference()}>{t('引用')}</button>}
      </div>
    </div>
    {!detail ? <p className="rp-changes__status" role="status">{t('正在读取改动…')}</p>
      : detail.state === 'error' ? <p className="rp-changes__status" role="alert">{t('无法读取改动。')}
        <button type="button" className="rp-changes__link" onClick={retry}>{t('重试')}</button></p>
      : detail.state === 'unavailable' ? <p className="rp-changes__status" role="status">{t(reasons[detail.reason])}
        {net ? <button type="button" className="rp-changes__link" onClick={onHistory}>{t('查看编辑记录')}</button>
          : !missing && <a className="rp-changes__link" href={download} download>{t('下载补丁')}</a>}</p>
      : detail.state === 'unchanged' ? <p className="rp-changes__status" role="status">
        <Check size={14} />{t('本轮编辑相互抵消，没有净变化。')}</p>
      : <PatchBody text={detail.text} split={split} position={position} onReference={reference}
          onUpdate={update ? (hunk, index, line) => reference(hunk, index, line, update) : undefined} />}
  </div>;
}

function History({ conversation, latest, target, insert }: {
  conversation: string; latest?: string; target?: DiffTarget; insert: InsertReference;
}) {
  const t = useUiText();
  const [query, setQuery] = useState(''), [searching, setSearching] = useState(false);
  const [filter, setFilter] = useState('');
  const [run, setRun] = useState(target?.runId ?? '');
  const [path, setPath] = useState(target?.path);
  // Only chat references specify an explicit edit/net view. Opening an edit
  // from a checkpoint or another tool should not imply someone commented on it.
  const origin = target?.patchId && target.net != null
    ? { patchId: target.patchId, net: target.net, position: target.position } : undefined;
  const [followed, setFollowed] = useState<FollowedEdit | undefined>(origin && target?.followed);
  const display = followed?.latest ?? target;
  const [focus, setFocus] = useState(display?.patchId);
  const [through, setThrough] = useState(!!display?.net && !!display.patchId);
  const [net, setNet] = useState(through);
  const [split, setSplit] = useState(() => preferences.read('patch-split', false));
  const [opened, setOpened] = useState<string | null>();
  const [selections, setSelections] = useState<Record<string, string>>({});
  const [runs, setRuns] = useState<Map<string, number>>(new Map());
  const [viewed, setViewed] = useState(() => {
    const value = preferences.read<string[]>('patch-viewed:'+conversation, []);
    return new Set(Array.isArray(value) ? value.filter(id => typeof id === 'string') : []);
  });
  const [unread, setUnread] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const state = usePatchHistory(conversation, latest, { path, runId: run, q: filter }, focus);
  useEffect(() => {
    const id = window.setTimeout(() => setFilter(query.trim()), 160);
    return () => window.clearTimeout(id);
  }, [query]);
  useEffect(() => {
    if (!state.items.length) return;
    setRuns(previous => {
      const next = new Map(previous);
      for (const item of state.items) next.set(item.runId, Math.max(item.at, next.get(item.runId) ?? 0));
      return next;
    });
  }, [state.items]);
  useEffect(() => { if (searching) search.current?.focus(); }, [searching]);
  const rows = useMemo(() => patchGroups(through ? state.items.filter(item => item.id === focus)
    : !unread || net ? state.items : state.items.filter(item => !viewed.has(item.id))),
    [state.items, unread, net, viewed, through, focus]);
  const duplicates = useMemo(() => {
    const seen = new Set<string>(), repeated = new Set<string>();
    for (const { versions: [file] } of rows) {
      if (seen.has(file.path)) repeated.add(file.path);
      seen.add(file.path);
    }
    return repeated;
  }, [rows]);
  const requested = focus && rows.find(row => row.versions.some(item => item.id === focus));
  const active = opened === undefined ? (requested ? requested.key : state.focusMissing ? null : rows[0]?.key) : opened;
  const selectedIn = (row: typeof rows[number]) => net ? row.versions[0]
    : row.versions.find(v => v.id === (selections[row.key] ?? focus)) ?? row.versions[0];
  const choose = (key: string | null) => {
    setOpened(key);
    if (!key) return;
    requestAnimationFrame(() => {
      const title = root.current?.querySelector<HTMLButtonElement>('.rp-change-file__title[aria-expanded="true"]');
      title?.focus({ preventScroll: true });
      title?.scrollIntoView({ block: 'nearest' });
    });
  };
  useEffect(() => {
    if (requested && opened === undefined) {
      root.current?.querySelector('.rp-change-file__title[aria-expanded="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [requested, opened]);
  const hasFilter = !!run || !!path || !!filter || !!focus;
  const reset = () => {
    setQuery(''); setFilter(''); setRun(''); setPath(undefined); setFocus(undefined);
    setOpened(undefined); setSelections({}); setNet(false); setThrough(false); setUnread(false); setFollowed(undefined);
  };
  const openReference = (next?: FollowedEdit) => {
    const link = next?.latest ?? origin;
    if (!link) return;
    reset(); setSearching(false); setFollowed(next);
    setFocus(link.patchId); setThrough(link.net); setNet(link.net);
  };
  const cited = !!origin && focus === display?.patchId && net === display?.net && (!net || through);
  // Keep the quoted file in view even if dozens of other files changed later.
  const displayedRows = cited && requested ? [requested, ...rows.filter(row => row !== requested)] : rows;
  const back = followed && <button type="button" className="rp-changes__link"
    onClick={() => openReference()}>{t('返回引用')}</button>;
  const switchMode = (toNet: boolean) => {
    const row = rows.find(r => r.key === active) ?? rows[0];
    if (toNet) {
      const selected = row && selectedIn(row);
      const selectedRun = selected?.runId ?? run;
      if (!selectedRun) return;
      setRun(selectedRun);
      setFocus(selected?.id);
      setUnread(false);
    }
    setThrough(false);
    setNet(toNet);
  };
  const toggleViewed = (id: string) => {
    const next = new Set(viewed);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    preferences.write('patch-viewed:'+conversation, [...next].slice(-2048));
    setViewed(next);
    if (unread) setOpened(undefined);
  };
  const showSplit = split ? t('切换统一对比视图') : t('切换分栏对比视图');
  const runText = run ? (runs.has(run) ? stamp(runs.get(run)!) : t('已选轮次')) : t('全部轮次');
  const viewedCount = state.items.filter(item => viewed.has(item.id)).length;
  const listLabel = filesLabel(t, rows.length);
  const total = versionsLabel(t, rows.reduce((n, row) => n + row.versions.length, 0));
  const loading = state.loading || filter !== query.trim();
  const mode = net ? 'net' : 'history';
  return <div className="rp-changes" ref={root}>
    <div className="rp-changes__toolbar">
      <div className="rp-changes__modes">
        <RoppoSegmented id="patch-mode" value={mode} disabled={!net && !rows.length && !run} variant="underline" ariaLabel={t('改动视图')}
          items={[{ value: 'history', label: t('编辑记录') }, { value: 'net', label: t('本轮净变化') }]}
          onChange={value => switchMode(value === 'net')} />
      </div>
      <button type="button" title={t('搜索文件或助理')} aria-label={t('搜索文件或助理')} aria-pressed={searching}
        onClick={() => { if (through) reset(); setSearching(!searching); if (searching) { setQuery(''); setFilter(''); } }}>
        <Search size={15} />
      </button>
      <button type="button" title={showSplit} aria-label={showSplit} aria-pressed={split}
        onClick={() => { preferences.write('patch-split', !split); setSplit(!split); }}>
        {split ? <AlignJustify size={15} /> : <Columns2 size={15} />}
      </button>
    </div>
    {searching && <label className="rp-changes__search">
      <Search size={14} /><input ref={search} type="search" maxLength={256} autoComplete="off"
        placeholder={t('搜索文件或助理')} aria-label={t('搜索文件或助理')} value={query}
        onChange={event => { setQuery(event.target.value); setFocus(undefined); setOpened(undefined); }}
        onKeyDown={event => {
          if (event.key === 'Escape') {
            event.preventDefault(); event.stopPropagation(); setQuery(''); setFilter(''); setSearching(false);
          }
        }} />
    </label>}
    <div className="rp-changes__overview">
      <div className="rp-changes__scope">
        {through ? <span>{rows[0] ? stamp(rows[0].versions[0].at) : t('已选轮次')}</span> :
        <Picker value={run} label={t('选择轮次')} display={runText} onPick={value => {
          setRun(value); setFocus(undefined); setOpened(undefined);
          if (!value) setNet(false);
        }}>
          <option value="">{t('全部轮次')}</option>
          {run && !runs.has(run) && <option value={run}>{runText}</option>}
          {[...runs.entries()].sort((a, b) => b[1] - a[1]).map(([id, at]) =>
            <option key={id} value={id}>{stamp(at)} · {id.slice(-8)}</option>)}
        </Picker>}
        {path && <button className="rp-changes__link" type="button" onClick={() => { setPath(undefined); setOpened(undefined); }}>
          <bdi>{path}</bdi><X size={12} /></button>}
        {state.fresh && (!cited || followed) ? <button type="button" className="rp-changes__link" onClick={() => { reset(); void state.load(); }}>
          <RefreshCw size={13} />{t('有新改动')}</button> : hasFilter && <button type="button" className="rp-changes__link" onClick={reset}>
          {t('查看全部')}</button>}
      </div>
      {!through && !!state.items.length && <div className="rp-changes__summary">
        {rows.length > 1 ? <Picker label={t('跳转到文件')} display={listLabel}
          value={active ?? ''} onPick={choose}>
          <option value="">{t('收起全部')}</option>
          {displayedRows.map(({key, versions}) => <option key={key} value={key}>{versions[0].path} · {versions[0].author}</option>)}
        </Picker> : <span>{listLabel}</span>}
        <span>·</span><span>{total}{state.before ? ' ('+t('已加载')+')' : ''}</span>
        {!net && <button type="button" className="rp-changes__link" aria-pressed={unread}
          title={t('仅显示未看')} aria-label={t('仅显示未看')} onClick={() => { setUnread(!unread); setOpened(undefined); }}>
          {unread ? t('未看') : t('已看')+' '+viewedCount+'/'+state.items.length}
        </button>}
      </div>}
    </div>
    {net && <p className="rp-changes__muted rp-changes__explain">
      {t('仅合并所选轮次已记录的编辑。未记录的工作区变化不在内。')}</p>}
    {state.focusMissing && <p role="status" className="rp-changes__status">{t('此版本已不可用，请选择其他记录。')}{back}</p>}
    {displayedRows.map(row => {
      const { key, versions } = row;
      const selected = selectedIn(row), open = key === active;
      return <section className="rp-change-file" data-path={selected.path} key={key}>
        <button type="button" className="rp-change-file__title" onClick={() => choose(open ? null : key)}
          aria-expanded={open}>
          <ChevronRight className="rp-changes__arrow" size={14} />
          <FileDiff size={14} />
          <Path file={selected} />
          {duplicates.has(selected.path) && <span className="rp-changes__muted rp-changes__source"
            title={selected.author + ' · ' + selected.scope}>{selected.author || selected.scope.slice(-8)}</span>}
          {!net && <>
            {selected.change && <span className="rp-changes__muted">{t(labels[selected.change])}</span>}
            <Counts change={selected} />
            {versions.length > 1 && <span className="rp-changes__muted">{t('{n} 个版本').replace('{n}', String(versions.length))}</span>}
            {versions.every(item => viewed.has(item.id)) && <Check size={14} aria-label={t('已看')} />}
          </>}
        </button>
        {open && cited && origin && focus === selected.id &&
          <PatchReferenceNotice key={selected.id+mode} conversation={conversation} revision={latest} origin={origin}
            followed={followed} open={openReference} />}
        {open && <VersionBody key={selected.id+mode} conversation={conversation} selected={selected} versions={versions}
          through={through} draftHref={cited && followed && focus === selected.id ? target?.draftHref : undefined}
          position={display?.patchId === selected.id && focus === selected.id &&
            Boolean(display.net) === net && (!net || through) ? display.position : undefined}
          onPick={id => setSelections(old => ({ ...old, [key]: id }))} split={split} net={net}
          reviewed={viewed.has(selected.id)} mark={() => toggleViewed(selected.id)} insert={insert}
          onHistory={() => switchMode(false)} />}
      </section>;
    })}
    {state.error ? <p className="rp-changes__status" role="alert">{t('无法读取改动。')}
      <button type="button" className="rp-changes__link" onClick={() => void state.load(state.before)}>{t('重试')}</button>{back}</p>
      : loading ? <p className="rp-changes__status" role="status">{t('正在读取改动…')}</p>
      : !rows.length && !state.focusMissing && <p className="rp-changes__status" role="status">
        {unread ? t('已加载的改动都看过了。') : hasFilter ? t('没有匹配的改动。') : t('还没有文件改动。')}</p>}
    {!through && !!state.before && !loading && !state.error && <button type="button" className="rp-changes__earlier"
      onClick={() => void state.load(state.before)}>{t('加载更早的编辑')}</button>}
  </div>;
}

export function RoppoFileDiffView({ diffs, onInsertReference }: {
  diffs?: FileDiffSummary[];
  onInsertReference: InsertReference;
}) {
  const live = useWorkspaceData(), target = useDiffTarget(), t = useUiText();
  const conversation = live?.selected;
  if (!conversation) return <div className="rp-changes">
    {diffs?.length ? diffs.map(change => <div key={change.file}>
      <strong>{change.file}</strong><Counts change={change} />
      <pre className="rp-patch__plain">{change.lines.map(l => (l.kind === 'add' ? '+' : l.kind === 'del' ? '-' : ' ') + l.code).join('\n')}</pre>
    </div>) : <p className="rp-changes__status">{t('还没有文件改动。')}</p>}
  </div>;
  const latest = live?.current?.conversation.id === conversation
    ? live.current.messages.findLast(m => m.fileChanges?.length)?.fileChanges?.at(-1)?.id : undefined;
  return <History key={conversation+':'+(target?.key ?? 0)} conversation={conversation}
    latest={latest} target={target} insert={onInsertReference} />;
}
