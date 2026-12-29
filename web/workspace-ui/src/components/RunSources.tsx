import { useEffect, useState } from 'react';
import { ArrowUpRight, ChevronRight } from 'lucide-react';
import type { RunSources } from '../../../shared/run-sources';
import { request, threadPath, WorkspaceRequestError } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { useReviewActive } from '../live/review-navigation';
import type { TaskLinks } from './TaskCenterDetail';
import './run-sources.css';

type Props = Pick<TaskLinks, 'onSelectConversation'> & {
  conversationId: string; runId: string; replyId: string; revision: number;
};

const memoryNames = { fact: '对话记忆', rule: '行为规则', profile: '个人偏好' };
const origins = { past_request: '源于用户要求', unverified_report: '助理记录，未经独立核实', saved_method: '自建方法' };

function SourceList({ conversationId, runId, replyId, onSelectConversation }: Props) {
  const t = useUiText();
  const [result, setResult] = useState<RunSources | 'unavailable' | 'error'>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = new URLSearchParams({ run: runId, reply: replyId });
    request<RunSources>(threadPath(conversationId, '/run-sources?' + query), { signal, cache: 'no-store' })
      .then(data => {
        if (signal.aborted) return;
        setResult(data.runId === runId && data.replyId === replyId && Array.isArray(data.memories) &&
          Array.isArray(data.experience) ? data : 'unavailable');
      }).catch(error => {
        if (!signal.aborted) setResult(error instanceof WorkspaceRequestError && [403, 404, 410].includes(error.status)
          ? 'unavailable' : 'error');
      });
    return () => controller.abort();
  }, [conversationId, runId, replyId, retry]);

  if (!result) return <p role="status">{t('正在加载…')}</p>;
  if (result === 'error') return <div className="task-action-error">
    <span role="alert">{t('暂时无法核对本轮依据。')}</span>
    <button type="button" onClick={() => { setResult(undefined); setRetry(n => n + 1); }}>{t('刷新')}</button>
  </div>;
  if (result === 'unavailable' || (!result.skill && !result.experience.length && !result.memories.length)) {
    return <p role="status">{t('暂无可核对的依据。')}</p>;
  }
  const { skill, experience, memories } = result;
  return <>
    <small>{t('这里只显示可核对的记录，无法判断它们对回复的影响。')}</small>
    <ul>
      {skill && <li>
        <bdi>{skill.name}</bdi>
        <small>{t('你选择的技能')} · {t(skill.loaded ? '技能已加载' : '无加载记录')} · {t('版本未记录')}</small>
      </li>}
      {experience.map((source, i) => <li key={i}>
        <bdi>{source.method}</bdi>
        <small>{[
          t(origins[source.origin]),
          source.offered && t('已提供候选'),
          source.inspected && t('已查看'),
          source.compared && t('已参与对照'),
          source.choice && t(source.choice === 'use' ? '助理标记采用' : '助理标记拒绝'),
          source.executions > 0 && t('已运行 {n} 次').replace('{n}', String(source.executions)),
        ].filter(Boolean).join(' · ')}</small>
        {source.version && <small>{t('方法版本')} <code>{source.version}</code></small>}
        {source.messageId && <button type="button" className="task-text-action"
          onClick={() => onSelectConversation(conversationId, source.messageId)}>
          {t('查看经验来源')}<ArrowUpRight size={14} aria-hidden />
        </button>}
      </li>)}
      {memories.map(item => <li key={item.messageId + '#' + item.revision} className="run-memory">
        <span>{t(memoryNames[item.kind])}
          <small>{t('已召回')} · {t('修订 {n}').replace('{n}', String(item.revision))}</small>
        </span>
        <button type="button" className="task-text-action"
          onClick={() => onSelectConversation(conversationId, item.messageId)}>
          {t('查看原消息')}<ArrowUpRight size={14} aria-hidden />
        </button>
      </li>)}
    </ul>
  </>;
}

export function RunSourceDisclosure(props: Props) {
  const t = useUiText();
  const active = useReviewActive();
  const [open, setOpen] = useState(false);
  // Drop private summaries on close, refresh, navigation and turn changes.
  return <details className="run-sources" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><ChevronRight size={15} aria-hidden />{t('本轮依据')}</summary>
    {active && open && <SourceList key={JSON.stringify([props.conversationId, props.runId, props.replyId, props.revision])}
      {...props} />}
  </details>;
}
