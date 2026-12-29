import { useId, useMemo, useState } from 'react';
import {
  ChevronDown, ClipboardList, GitBranch, GitCommitHorizontal, GitMerge, Link2, ListTree,
  RefreshCw, Search, X,
} from 'lucide-react';
import type { CommitEvidence } from '../../../shared/delivery-evidence';
import { useOpenCall } from '../live/call-view';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { useOpenTasks } from '../live/task-navigation';
import { type HistoryEntry, useCommitTrail } from '../live/workbench';
import { useWorkspaceData } from '../live/WorkspaceData';
import { CopyButton } from './preserved/CopyButton';
import './commit-trail.css';

function CommitLinks({ links, conversation }: { links?: CommitEvidence[]; conversation?: string }) {
  const t = useUiText();
  const calls = useOpenCall();
  const tasks = useOpenTasks();
  if (!conversation || !links?.length) return <small>{t('未找到与本会话关联的提交或推送记录。')}</small>;
  return <>{links.map((link, index) => {
    const target = { conversationId: conversation, runId: link.runId };
    return <div key={index} className="commit-trail-links">
      <span>{t(link.kind === 'push' ? '会话中的推送' : '项目提交')}
        {link.check && ' · ' + t(link.check === 'passed' ? '项目测试通过' : '项目测试失败')}
      </span>
      <button type="button" onClick={() => calls({ ...target, callId: link.callId })}><ListTree size={13} />{t(link.callId ? '来源调用' : '本轮调用')}</button>
      <button type="button" onClick={() => tasks(target)}><ClipboardList size={13} />{t('本轮任务')}</button>
    </div>;
  })}</>;
}

function CommitRow({ item, conversation, format, reveal }: {
  item: HistoryEntry; conversation?: string; format: (at: number) => string; reveal?: boolean;
}) {
  const t = useUiText();
  const id = useId();
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? !!reveal;
  const linked = !!item.evidence?.length || item.commits?.some(child => child.evidence?.length);
  const Marker = item.commits?.length ? GitMerge : GitCommitHorizontal;
  const date = Number.isFinite(item.at) && Math.abs(item.at) < 8.64e15 ? format(item.at) : '';
  return <li className="commit-trail-row">
    <Marker className="commit-trail-marker" size={16} aria-hidden />
    <div className="commit-trail-summary">
      <button type="button" className="commit-trail-entry" aria-controls={id} aria-expanded={open}
        onClick={() => setExpanded(!open)}>
        <span className="commit-trail-meta">
          <code>{item.id.slice(0, 8)}</code>
          <span>{item.author.name || t('未知作者')}</span>
          {linked && <span className="commit-trail-linked" title={t('有关联会话')}>
            <Link2 size={13} aria-label={t('有关联会话')} />
          </span>}
          <ChevronDown size={13} aria-hidden />
        </span>
        <span>{item.message || t('无提交说明')}</span>
        {date && <time>{date}</time>}
      </button>
      <CopyButton className="commit-trail-icon" value={item.id} label={t('复制提交哈希')} />
    </div>
    <div id={id} hidden={!open} className="commit-trail-detail">
      {open && <>
        <code className="commit-trail-sha">{item.id}</code>
        {item.body && <p>{item.body}</p>}
        <CommitLinks links={item.evidence} conversation={conversation} />
        {!!item.commits?.length && <>
          <h4>{t('合并的提交')}</h4>
          <ol>{item.commits.map(child => <CommitRow key={child.id} item={child} conversation={conversation} format={format} />)}</ol>
        </>}
      </>}
    </div>
  </li>;
}

function matches(item: HistoryEntry, needle: string) {
  return [item.id, item.message, item.author.name, item.body].some(text => text?.toLowerCase().includes(needle));
}

const loadProblem = {
  changed: '分支有更新，请刷新后再查看。',
  missing: '仓库已不可用，请刷新仓库列表。',
  unavailable: '暂时无法读取提交记录。',
};

export function RoppoCommitTrailView() {
  const conversation = useWorkspaceData()?.selected;
  const t = useUiText();
  const { language } = useInterfacePreferences();
  const format = useMemo(() => new Intl.DateTimeFormat(language === 'en' ? 'en-GB' : 'zh-CN', {
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format, [language]);
  const history = useCommitTrail(conversation);
  const { trail, loading, problem } = history;
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const items = trail?.commits ?? [];
  const rows = items.flatMap(item => {
    const self = !needle || matches(item, needle);
    const child = !self && item.commits?.some(entry => matches(entry, needle));
    return self || child ? [{ item, reveal: !!child }] : [];
  });
  const hasRepository = !!trail?.repositories.length;
  const canLoad = trail?.hasMore && !trail.limited;
  return <section className="commit-trail" aria-label={t('提交记录')}>
    <div className="commit-trail-controls">
      {hasRepository ? <>
        <select aria-label={t('仓库')} value={trail.repository ?? ''} disabled={loading}
          onChange={event => { setQuery(''); history.selectRepository(event.target.value); }}>
          {trail.repositories.map(repo => <option key={repo.id} value={repo.id}>
            {repo.id === 'local' && repo.label === 'Session workspace' ? t('会话工作区') : repo.label}
          </option>)}
        </select>
        {!!trail.branches?.length && <label>
          <GitBranch size={13} aria-hidden />
          <select aria-label={t('分支')} value={trail.branch ?? ''} disabled={loading}
            onChange={event => { setQuery(''); history.selectBranch(event.target.value); }}>
            {trail.branches.map(branch => <option key={branch} value={branch}>{branch}</option>)}
          </select>
        </label>}
      </> : <span>{t('提交记录')}</span>}
      <button className="commit-trail-icon" type="button" title={t('刷新提交记录')} aria-label={t('刷新提交记录')}
        disabled={loading} onClick={history.refresh}><RefreshCw size={14} /></button>
    </div>
    {items.length > 0 && <div className="commit-trail-search">
      <Search size={14} aria-hidden />
      <input value={query} onChange={e => setQuery(e.target.value)} placeholder={t('在已载入的提交中搜索')}
        aria-label={t('在已载入的提交中搜索')} />
      {query && <button type="button" className="commit-trail-icon" aria-label={t('清空搜索')}
        onClick={() => setQuery('')}><X size={14} /></button>}
    </div>}
    {rows.length > 0 && <ol>
      {rows.map(({item, reveal}) => <CommitRow key={item.id + String(reveal)} item={item} format={format}
        conversation={conversation} reveal={reveal} />)}
    </ol>}
    {problem ? <p className="commit-trail-state" role="alert">
      {t(loadProblem[problem])}
      <button type="button" onClick={canLoad ? history.older : history.refresh}>{t('重试')}</button>
    </p> : loading ? <p className="commit-trail-state" role="status">{t('正在读取提交…')}</p> : <>
      {!rows.length && <p className="commit-trail-state" role="status">{t(
        !hasRepository ? '当前会话没有可用的 Git 仓库。' : items.length ? '已载入的提交中没有匹配项。' : '此分支还没有提交。',
      )}</p>}
      {canLoad && <button type="button" className="commit-trail-more" onClick={history.older}>{t('更早的提交')}</button>}
      {trail?.limited && <p className="commit-trail-state">{t(trail.repository === 'local'
        ? '已显示最近 1,000 条主线提交。' : '已显示 GitHub 返回的主线记录，可能还有更早的提交。')}</p>}
    </>}
  </section>;
}
