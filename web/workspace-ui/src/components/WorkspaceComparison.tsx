import { useRef, useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, GitFork, Search } from 'lucide-react';
import { threadPath } from '../live/api';
import {
  comparisonQuery, orientChange, pageSize, selectionLimit, workspaceChoice, type CheckpointCompareProps,
  type Comparison, type WorkspaceSnapshot,
} from '../live/checkpoint-compare';
import { useUiText } from '../live/interfaceText';
import { useCheckpointRead } from '../live/useCheckpoints';
import { PatchBody } from './PatchBody';

type FileChange = Comparison['files'][number];
type Props = Pick<CheckpointCompareProps, 'conversation' | 'preview' | 'onFork' | 'disabled'> & {
  from: WorkspaceSnapshot;
  to: WorkspaceSnapshot;
  single: boolean;
  locked: boolean;
};
type Patch = { text: string } | { reason: 'binary' | 'large' };
const status = { A: '已新增', M: '已修改', D: '已删除' };

function FilePreview({ path }: { path: string }) {
  const t = useUiText();
  const { data, problem, retry } = useCheckpointRead<Patch>(path);
  if (problem) return <p role="alert" className="cp-feedback">{t(problem)}
    <button type="button" className="cp-action" onClick={retry}>{t('重试')}</button>
  </p>;
  if (!data) return <p role="status" className="cp-feedback">{t('正在载入…')}</p>;
  if ('reason' in data) return <p className="cp-feedback">{t(data.reason === 'binary'
    ? '二进制文件无法预览。' : '文件较大，无法预览。')}</p>;
  return <PatchBody text={data.text} />;
}

export function WorkspaceComparison({ conversation, from, to, single, preview, onFork, disabled, locked }: Props) {
  const t = useUiText();
  const base = threadPath(conversation, comparisonQuery(from, to));
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [shown, show] = useState('');
  const [selection, setSelection] = useState(new Map<string, FileChange>());
  const [initialTarget] = useState(to.point);
  const reversed = initialTarget !== to.point;
  const [selectedOnly, setSelectedOnly] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const { data, problem, retry } = useCheckpointRead<Comparison>(
    single ? undefined : base + '&offset=' + offset + '&q=' + encodeURIComponent(query), query ? 200 : 0);
  const count = selection.size;
  const selected = [...selection.values()].map(row => orientChange(row, reversed));
  const files = selectedOnly ? selected : data?.files;
  const includesRemoval = selected.some(change => change.status === 'D');
  const unchecked = files?.filter(row => !selection.has(row.path)) ?? [];
  const toggle = (change: FileChange) => {
    const next = new Map(selection);
    if (next.has(change.path)) next.delete(change.path);
    else if (next.size < selectionLimit) next.set(change.path, orientChange(change, reversed));
    if (!next.size) setSelectedOnly(false);
    setSelection(next);
  };
  const resetList = (start: number) => {
    setOffset(start);
    show('');
    list.current?.scrollTo(0, 0);
    // On short screens the entire pane scrolls with the list.
    list.current?.parentElement?.scrollTo(0, 0);
  };
  const fork = () => {
    if (locked || (!single && !data)) return;
    // ForkScope reports failures and preserves the operation for safe retries.
    void onFork(workspaceChoice(from, to, [...selection.keys()])).catch(() => {});
  };

  const history = t(preview.truncated ? '截至这里，仅继承最近 {n} 条记录' : '继承至此的 {n} 条记录')
    .replace('{n}', String(preview.count));
  const scope = count ? t('复制基准版本，仅应用所选 {n} 项改动').replace('{n}', String(count)) :
    t(single ? '复制初始版本的全部文件' : '复制目标版本的全部文件');

  return <>
    {!single && <div className="cpv-filter">
      {((data?.total ?? 0) > 8 || query) && !selectedOnly ? <label className="cp-search">
        <Search size={14} /><input type="search" value={query} maxLength={500} disabled={locked}
          placeholder={t('筛选文件')} aria-label={t('筛选文件')}
          onChange={event => { setQuery(event.target.value); resetList(0); }} />
      </label> : <span className="cpv-spacer">{!count && !!data?.total && t('勾选可只应用部分改动')}</span>}
      {data && !selectedOnly && <span aria-live="polite">
        {t(!query && data.total === 1 ? '1 个文件' : '{n} 个文件')
          .replace('{n}', (query ? data.matched + ' / ' : '') + data.total)}
      </span>}
      {!!unchecked.length && files && files.length >= 5 && count + unchecked.length <= selectionLimit &&
        <button type="button" className="cp-action" disabled={locked} onClick={() => {
          const next = new Map(selection);
          for (const row of unchecked) next.set(row.path, orientChange(row, reversed));
          setSelection(next);
        }}>{t('全选本页')}</button>}
      {!!count && <>
        <button type="button" className="cp-action" disabled={locked} aria-pressed={selectedOnly}
          onClick={() => { setSelectedOnly(!selectedOnly); resetList(offset); }}>
          {selectedOnly ? t('查看全部') : t('已选 {n} 项').replace('{n}', String(count))}
        </button>
        <button type="button" disabled={locked} className="cp-action" onClick={() => {
          setSelection(new Map());
          setSelectedOnly(false);
        }}>{t('清空选择')}</button>
      </>}
    </div>}

    <div className="cpv-list clean-scroll" ref={list}>
      {single ? <p className="cpv-empty">{t('目前只有初始副本。保存当前版本后即可查看文件改动。')}</p>
        : problem ? <p className="cp-feedback" role="alert">{t(problem)}
          <button type="button" className="cp-action" onClick={retry}>{t('重试')}</button>
        </p> : !data || !files ? <p role="status" className="cp-feedback">{t('正在对比文件…')}</p>
        : <>
          {!files.length && <p className="cpv-empty" role="status">{t(query ? '没有匹配的文件。'
            : data.identical ? '两个快照的内容相同。' : '两个版本之间没有可显示的文件改动。')}</p>}
          {files.map(row => {
            const { path } = row;
            const open = path === shown;
            const checked = selection.has(path);
            return <div key={path} className="cpv-change">
              <div className="cpv-row">
                <label><input type="checkbox" checked={checked}
                  aria-label={t('选择 {path}').replace('{path}', () => path)}
                  disabled={locked || (!checked && count >= selectionLimit)} onChange={() => toggle(row)} /></label>
                <button type="button" aria-expanded={open} onClick={() => show(open ? '' : path)}>
                  <span data-change={row.status}>{t(status[row.status])}</span><bdi>{path}</bdi>
                  <ChevronDown size={14} />
                </button>
              </div>
              {open && <FilePreview path={base + '&path=' + encodeURIComponent(path)} />}
            </div>;
          })}

          {!selectedOnly && (offset > 0 || data.more) && <div className="cp-paging">
            <button type="button" className="cp-action" disabled={locked || offset <= 0}
              onClick={() => resetList(offset - pageSize)}><ChevronLeft size={13} />{t('上一页')}</button>
            <span>{offset + 1}–{offset + files.length} / {data.matched}</span>
            <button type="button" className="cp-action" disabled={locked || !data.more}
              onClick={() => resetList(offset + pageSize)}>{t('下一页')}<ChevronRight size={13} /></button>
          </div>}
          {data.omitted && <p className="cpv-note">{t('部分路径无法预览或单独选取，完整副本仍包含这些路径。')}</p>}
        </>}
    </div>
    <div className="cp-fork cpv-fork">
      <div className="cp-scope" role="status">
        <span>{scope}</span>
        {includesRemoval && <span data-tone="warning">{t('，含文件删除')}</span>}
        {count >= selectionLimit && <p>{t('每次最多选择 100 项。')}</p>}
        <p>{history} · {t('原会话和外部操作保持不变')}</p>
      </div>
      <button type="button" className="cp-primary" disabled={locked || (!single && !data)} onClick={fork}>
        <GitFork size={14} />{t(disabled ? '正在创建…' : '用副本新建助理')}
      </button>
    </div>
  </>;
}
