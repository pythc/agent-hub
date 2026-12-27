import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, GitFork, Search } from 'lucide-react';
import { changeCounts, fullCopyReason } from '../../../shared/workspace-changes';
import { threadPath } from '../live/api';
import {
  comparisonQuery, orientChange, pageSize, selectionLimit, workspaceChoice, type CheckpointCompareProps,
  type Comparison, type FileChoice, type WorkspaceSnapshot,
} from '../live/checkpoint-compare';
import { useUiText } from '../live/interfaceText';
import { useCheckpointRead } from '../live/useCheckpoints';
import { PatchBody } from './PatchBody';

type FileChange = Comparison['files'][number];
type Props = Pick<CheckpointCompareProps, 'conversation' | 'preview' | 'onFork' | 'disabled'> & FileChoice & {
  children: ReactNode;
  from: WorkspaceSnapshot;
  to: WorkspaceSnapshot;
  single: boolean;
  locked: boolean;
};
type Patch = { text: string } | { reason: 'binary' | 'large' };
const status = { A: '新增', M: '替换', D: '删除' };

function restoreFocus(target: RefObject<HTMLButtonElement>) {
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) target.current?.focus({ preventScroll: true });
  });
}

function Impact({ counts }: { counts: Comparison['counts'] }) {
  const t = useUiText();
  if (!counts.A && !counts.M && !counts.D) return null;
  return <div className="cpv-impact">
    <span>{t('相对基准')}</span>
    {counts.A > 0 && <span>{t('新增 {n}').replace('{n}', String(counts.A))}</span>}
    {counts.M > 0 && <span>{t('替换 {n}').replace('{n}', String(counts.M))}</span>}
    {counts.D > 0 && <span data-tone="warning">{t('删除 {n}').replace('{n}', String(counts.D))}</span>}
  </div>;
}

function FilePreview({ path, opener }: { path: string; opener: RefObject<HTMLButtonElement> }) {
  const t = useUiText();
  const { data, problem, retry } = useCheckpointRead<Patch>(path);
  if (problem) return <p role="alert" className="cp-feedback">{t(problem)}
    <button type="button" className="cp-action" onClick={() => { opener.current?.focus(); retry(); }}>{t('重试')}</button>
  </p>;
  if (!data) return <p role="status" className="cp-feedback">{t('正在载入…')}</p>;
  if ('reason' in data) return <p className="cp-feedback">{t(data.reason === 'binary'
    ? '二进制内容无法预览，按整个文件处理。' : '文件过大，无法预览，按整个文件处理。')}</p>;
  return <PatchBody text={data.text} />;
}

export function WorkspaceComparison({ children, conversation, from, to, single, preview, onFork, disabled, locked,
  selective, setSelective }: Props) {
  const t = useUiText();
  const scopeId = useId();
  const primary = useRef<HTMLButtonElement>(null);
  const whole = useRef<HTMLButtonElement>(null);
  const showSelected = useRef<HTMLButtonElement>(null);
  const opened = useRef<HTMLButtonElement>(null);
  const base = threadPath(conversation, comparisonQuery(from, to));
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [shown, show] = useState('');
  const [chosen, setSelection] = useState<Map<string, FileChange>>();
  const selection = chosen ?? new Map<string, FileChange>();
  const [initialTarget] = useState(to.version);
  const reversed = initialTarget !== to.version;
  const [selectedOnly, setSelectedOnly] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const { data, problem, retry } = useCheckpointRead<Comparison>(
    single ? undefined : base + '&offset=' + offset + '&q=' + encodeURIComponent(query), query ? 200 : 0);
  const count = selection.size;
  const selected = [...selection.values()].map(row => orientChange(row, reversed));
  const files = selectedOnly ? selected : data?.files;
  const choice = workspaceChoice(from, to, selective ? selected : undefined);
  const counts = selective ? changeCounts(selected) : data?.counts;
  const unchecked = files?.filter(row => !selection.has(row.path) && !fullCopyReason(row)) ?? [];
  const toggle = (change: FileChange) => {
    const next = new Map(selection);
    if (next.has(change.path)) next.delete(change.path);
    else if (next.size < selectionLimit && !fullCopyReason(change)) next.set(change.path, orientChange(change, reversed));
    if (!next.size) setSelectedOnly(false);
    if (selectedOnly) restoreFocus(next.size ? showSelected : whole);
    setSelective(true);
    setSelection(next);
  };
  const resetList = (start: number) => {
    setOffset(start);
    show('');
    list.current?.scrollTo(0, 0);
    // On short screens the version pickers scroll with the list. Keep the
    // filter within reach without jumping back to the top on each keystroke.
    const body = list.current?.parentElement;
    const filter = list.current?.previousElementSibling;
    if (body?.scrollTop && filter) body.scrollTop += Math.min(0, filter.getBoundingClientRect().top - body.getBoundingClientRect().top);
  };
  const fork = () => {
    if (locked || (!single && !data) || !choice) return;
    // ForkScope reports failures and preserves the operation for safe retries.
    void onFork(choice).catch(() => restoreFocus(primary));
  };

  const history = t(preview.truncated ? '截至这里，仅继承最近 {n} 条记录' : '继承至此的 {n} 条记录')
    .replace('{n}', String(preview.count));
  const scope = selective ? t(count === 1 ? '复制基准版本，仅应用所选 1 项改动'
    : '复制基准版本，仅应用所选 {n} 项改动').replace('{n}', String(count)) :
    t(single ? '复制初始版本的全部文件' : '复制目标版本的全部文件');

  return <>
    <div className="cpv-browser clean-scroll">
      {children}
      {!single && <div className="cpv-filter">
        {((data?.total ?? 0) > 8 || query) && !selectedOnly ? <label className="cp-search">
          <Search size={14} /><input type="search" value={query} maxLength={500} disabled={locked}
            placeholder={t('筛选文件')} aria-label={t('筛选文件')}
            onChange={event => { setQuery(event.target.value); resetList(0); }} />
        </label> : <span className="cpv-spacer">{!count && !!data?.total && t('勾选后，其余文件保留基准版本')}</span>}
        {data && !selectedOnly && <span aria-live="polite">
          {t(!query && data.total === 1 ? '1 个文件' : '{n} 个文件')
            .replace('{n}', (query ? data.matched + ' / ' : '') + data.total)}
        </span>}
        {!!unchecked.length && files && files.length >= 5 && count + unchecked.length <= selectionLimit &&
          <button type="button" className="cp-action" disabled={locked} onClick={() => {
            const next = new Map(selection);
            for (const row of unchecked) next.set(row.path, orientChange(row, reversed));
            setSelective(true);
            setSelection(next);
            restoreFocus(showSelected);
          }}>{t('全选本页')}</button>}
        {!!count && <>
          <button ref={showSelected} type="button" className="cp-action" disabled={locked} aria-pressed={selectedOnly}
            onClick={() => { setSelectedOnly(!selectedOnly); resetList(offset); }}>
            {selectedOnly ? t('查看全部') : t('已选 {n} 项').replace('{n}', String(count))}
          </button>
          <button type="button" disabled={locked} className="cp-action" onClick={() => {
            setSelection(new Map());
            setSelectedOnly(false);
            restoreFocus(whole);
          }}>{t('清空选择')}</button>
        </>}
      </div>}

      <div className="cpv-list clean-scroll" ref={list} role="region" aria-label={t('改动文件')} tabIndex={-1}>
        {single ? <p className="cpv-empty">{t('目前只有初始副本。保存当前版本后即可查看文件改动。')}</p>
          : problem ? <p className="cp-feedback" role="alert">{t(problem)}
            <button type="button" className="cp-action" onClick={() => { list.current?.focus(); retry(); }}>{t('重试')}</button>
          </p> : !data || !files ? <p role="status" className="cp-feedback">{t('正在对比文件…')}</p>
          : <>
            {!files.length && <p className="cpv-empty" role="status">{t(query ? '没有匹配的文件。'
              : data.identical ? '两个快照的内容相同。' : '两个版本之间没有可显示的文件改动。')}</p>}
            {files.map((row, index) => {
              const { path } = row;
              const open = path === shown;
              const checked = selection.has(path);
              const reason = fullCopyReason(row);
              const actionId = scopeId + '-' + index;
              return <div key={path} className="cpv-change">
                <div className="cpv-row">
                  <label><input type="checkbox" checked={checked}
                    aria-describedby={reason ? actionId + ' ' + actionId + '-reason' : actionId}
                    aria-label={t('选择 {path}').replace('{path}', () => path)}
                    disabled={locked || (!checked && (!!reason || count >= selectionLimit))} onChange={() => toggle(row)} /></label>
                  <button type="button" ref={open ? opened : undefined} aria-describedby={reason ? actionId + '-reason' : undefined}
                    aria-expanded={open} onClick={() => show(open ? '' : path)}>
                    <span id={actionId} data-change={row.status}>{t(status[row.status])}</span><bdi>{path}</bdi>
                    <ChevronDown size={14} />
                  </button>
                </div>
                {reason && <p id={actionId + '-reason'} className="cpv-note">{t(reason === 'directory'
                  ? '基准中有文件占用上级目录，只能复制完整目标版本。'
                  : 'Git 已标记此文件待添加，无法单独删除。')}</p>}
                {open && <FilePreview path={base + '&path=' + encodeURIComponent(path)} opener={opened} />}
              </div>;
            })}

            {!selectedOnly && (offset > 0 || data.more) && <div className="cp-paging">
              <button type="button" className="cp-action" disabled={locked || offset <= 0}
                onClick={() => resetList(offset - pageSize)}><ChevronLeft size={13} />{t('上一页')}</button>
              <span>{offset + 1}–{offset + files.length} / {data.matched}</span>
              <button type="button" className="cp-action" disabled={locked || !data.more}
                onClick={() => resetList(offset + pageSize)}>{t('下一页')}<ChevronRight size={13} /></button>
            </div>}
          </>}
      </div>
    </div>
    <div className="cp-fork cpv-fork">
      <div className="cp-scope" id={scopeId} role="status">
        {choice ? <>
          <span>{scope}</span>
          {counts && <Impact counts={counts} />}
        </> : <>
          <span data-tone="warning">{t(count
            ? '所选项无法按此方向应用，请取消勾选受限文件。'
            : chosen ? '请勾选要带入副本的文件。' : '对比已更新，请重新勾选文件。')}</span>
          <button ref={whole} type="button" disabled={locked || (!single && !data)} className="cp-action cpv-whole" onClick={() => {
            setSelective(false);
            setSelection(new Map());
            setSelectedOnly(false);
            restoreFocus(primary);
          }}>{t('改用完整目标版本')}</button>
        </>}
        {data?.omitted && <p>{t(selective ? '未列出的路径（如链接）沿用基准版本。' : '未列出的路径（如链接）以目标版本为准。')}</p>}
        {count >= selectionLimit && <p>{t('每次最多选择 100 项。')}</p>}
        <p className="cpv-history"><span>{history}</span><span>{t('不改原件，不撤销命令或远端操作。')}</span></p>
      </div>
      <button ref={primary} type="button" className="cp-primary" aria-describedby={scopeId}
        disabled={locked || !choice || (!single && !data)} onClick={fork}>
        <GitFork size={14} />{t(disabled ? '正在创建…' : '用副本新建助理')}
      </button>
    </div>
  </>;
}
