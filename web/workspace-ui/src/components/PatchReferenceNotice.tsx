import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ArrowRight, History, RefreshCw } from 'lucide-react';
import type { RecordedLink, ReferenceUpdate } from '../../../../src/patch-reference.ts';
import { request } from '../live/api';
import { useUiText } from '../live/interfaceText';
import { patchPath } from '../live/patch-history';

export type FollowedEdit = Extract<ReferenceUpdate, { state: 'updated' }>;
const outcomes = {
  same: '后续编辑保留了这一行。',
  edited: '这一行后来有修改。',
  old: '引用的是已移除的原文，无法对应到新行。',
  removed: '引用行后来被删除。',
  separated: '引用范围被新行隔开，无法连续定位。',
  outside: '最新改动未包含引用行。',
  rewritten: '这一段已重写，无法确定对应行。',
  gap: '版本不连续，无法确定对应行。',
  version: '此后有新的编辑。',
  deleted: '这份文件后来被删除。',
  reverted: '这次改动已被改回。',
  lineReverted: '引用行已改回原文，文件还有其他改动。',
  replaced: '同名文件已被替换，无法对应原来的行。',
  binary: '后续包含二进制改动，无法定位文本行。',
} satisfies Record<FollowedEdit['outcome'], string>;

const rangeOutcomes: Partial<Record<FollowedEdit['outcome'], string>> = {
  same: '后续编辑保留了这几行。',
  edited: '这几行后来有修改。',
  old: '选区含已移除的原文，无法完整定位。',
  removed: '选区中有行被删除，无法完整定位。',
  outside: '最新改动未完整显示引用范围。',
  lineReverted: '选区中有改动已恢复原文。',
};

function useUpdate(conversation: string, link: RecordedLink, revision: string | undefined, following: boolean) {
  const query = new URLSearchParams({ kind: link.net ? 'net' : 'edit' });
  const position = link.position;
  if (position) query.set('hunk', String(position.hunk));
  if (position?.line) {
    query.set('side', position.line.side);
    query.set('line', String(position.line.number));
    if (position.line.end != null) query.set('end', String(position.line.end));
  }
  const url = patchPath(conversation, link.patchId) + '/reference?' + query;
  const [attempt, retry] = useState(0);
  const key = [url, revision, attempt].join('#');
  const [answer, setAnswer] = useState<{ key: string; data: ReferenceUpdate | { state: 'error' } }>();
  useEffect(() => {
    if (following) return;
    const controller = new AbortController();
    const { signal } = controller;
    request<ReferenceUpdate>(url, { signal }).then(data => {
      if (!signal.aborted) setAnswer({ key, data });
    }).catch(() => {
      if (!signal.aborted) setAnswer({ key, data: { state: 'error' } });
    });
    return () => controller.abort();
  }, [url, key, following]);
  return { data: answer?.key === key ? answer.data : undefined, retry: () => retry(n => n + 1) };
}

export function PatchReferenceNotice({ conversation, revision, origin, followed, open }: {
  conversation: string; revision?: string; origin: RecordedLink; followed?: FollowedEdit; open: (edit?: FollowedEdit) => void;
}) {
  const t = useUiText();
  const bar = useRef<HTMLDivElement>(null);
  const retried = useRef(false);
  useEffect(() => {
    const node = bar.current, section = node?.parentElement;
    if (!node || !section) return;
    // The message can wrap on phones or after a rename. Keep hunk jumps and
    // keyboard focus below the sticky notice at the user's actual font size.
    const panel = node.closest('[role="tabpanel"]');
    if (panel) node.style.top = '-' + getComputedStyle(panel).paddingTop;
    const measure = () => section.style.setProperty('--patch-notice-height', node.offsetHeight + 'px');
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => {
      observer.disconnect();
      section.style.removeProperty('--patch-notice-height');
    };
  }, []);
  const { data, retry } = useUpdate(conversation, origin, revision, !!followed);
  useEffect(() => {
    if (!retried.current || !data) return;
    retried.current = false;
    if (document.activeElement === document.body) {
      const next = bar.current?.querySelector('button') ??
        bar.current?.parentElement?.querySelector<HTMLElement>('[aria-current="location"]');
      next?.focus({ preventScroll: true });
    }
  }, [data]);
  const describe = (key: FollowedEdit['outcome']) => t(
    (origin.position?.line?.end && rangeOutcomes[key]) || outcomes[key]);
  let heading = t(origin.net ? '引用时的净变化' : '引用时的版本');
  let text: ReactNode;
  let action: ReactNode;
  if (followed) {
    heading = t(followed.latest.net ? '后续净变化' : '后续版本');
    const line = followed.latest.position?.line;
    text = line?.end ? t('对应到第 {n}–{end} 行').replace('{n}', String(line.number)).replace('{end}', String(line.end))
      : line ? t('对应到第 {n} 行').replace('{n}', String(line.number)) : describe(followed.outcome);
    action = <button className="rp-changes__link" type="button" onClick={() => open()}>
      <ArrowLeft size={13} />{t('返回引用')}</button>;
  } else if (!data) text = t('正在核对后续编辑…');
  else if (data.state === 'current') text = t('未发现后续编辑。');
  else if (data.state === 'unavailable') text = t(data.reason === 'large'
    ? '记录较多，无法核对后续编辑。' : data.reason === 'range' ? '原补丁中没有这个完整范围。'
    : '记录不完整，无法确定对应行。');
  else if (data.state === 'error') {
    text = t('暂时无法核对后续编辑。');
    action = <button className="rp-changes__link" type="button" onClick={() => { retried.current = true; retry(); }}>
      <RefreshCw size={13} />{t('重试核对')}</button>;
  } else {
    text = <>{data.renamedTo && <>{t('已改名为')} <bdi title={data.renamedTo}>{data.renamedTo}</bdi> · </>}
      {describe(data.outcome)}</>;
    const label = data.latest.position?.line?.end ? '查看对应范围' : data.latest.position ? '查看对应行' : data.outcome === 'deleted' ? '查看删除记录'
      : data.outcome === 'reverted' ? '查看撤销记录' : data.outcome === 'replaced' ? '查看替换记录' : '查看最新版本';
    action = <button className="rp-changes__link" type="button" onClick={() => open(data)}>
      {t(label)}<ArrowRight size={13} /></button>;
  }
  return <div ref={bar} className="rp-patch-notice" data-state={followed ? 'following' : data?.state ?? 'loading'}>
    <History size={14} />
    <span role="status"><strong>{heading}</strong> · {text}</span>
    {action}
  </div>;
}
