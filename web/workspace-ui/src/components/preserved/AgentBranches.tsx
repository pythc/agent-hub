import { useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { CallSummary } from './CallLink';
import { callStats, countsText, countLabel, durationText, visibleCall } from '../../live/call-summary';
import { useOpenCall } from '../../live/call-view';
import { useUiText } from '../../live/interfaceText';
import { Check, ChevronDown, ChevronRight, ListChecks } from 'lucide-react';
import type { TimelineUsage } from '../../../../../src/usage-contract';
import { BlobMascot } from '../BlobMascot';
import { RoppoTodoList } from '../RoppoTodoList';
import type { RoppoBotState } from '../../data/roppo-bot-state.ts';
import { timelineWindowMs, useTimelineMotion, useTimelineViewport } from './use-timeline-viewport';
import { TimelineTrack } from './timeline-track';
import { leadTimeline, type LeadPeriod } from './lead-timeline';
import { assistantLanes, branchPoints, timelinePeerLinks } from './assistant-lanes';
import { assistantExitMs, useAssistantLanes } from './use-assistant-lanes';
import { PeerHistory, TimelinePeerLinks } from './timeline-peer-links';
import type {
  AssistantStage,
  ContextReading,
  LeadCall,
  StageActivity,
  TimelineAssistant,
} from './timeline-types';
import './agent-branches.css';

const laneHeight = 50;
const leadY = laneHeight / 2;
const laneY = (index: number) => leadY + (index + 1) * laneHeight;
const tones = ['teal', 'purple', 'amber', 'emerald', 'rose'] as const;
const clock = (seconds: number) =>
  Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
const compact = (number: number) =>
  number >= 1_000_000 ? (number / 1_000_000).toFixed(2) + 'M'
  : number >= 1000 ? (number / 1000).toFixed(number >= 100_000 ? 0 : 1) + 'K' : String(number);
const STAGE_TITLES: Record<StageActivity, string> = {
  list: '查看目录',
  search: '搜索项目',
  read: '读取材料',
  edit: '整理改动',
  command: '运行命令',
  connector: '读取连接数据',
};

const stageTitle = (stage: AssistantStage, t: (s: string) => string) =>
  'title' in stage ? stage.title : t(STAGE_TITLES[stage.activity]);

function leadToolTitle(call: LeadCall, t: (s: string) => string) {
  if (call.trace?.kind === 'command' || call.name === 'workspace_shell') return t('运行命令');
  if (call.name === 'apply_artifact' || call.name === 'file_patch') return t('应用改动');
  return call.action;
}

function leadTitle(period: LeadPeriod, t: (s: string) => string) {
  if (period.kind === 'plan') return t('拆解任务');
  if (period.kind === 'summarize') return t('汇总结果');
  return period.calls.length > 1
    ? t('并行调用 {n} 次').replace('{n}', String(period.calls.length))
    : leadToolTitle(period.calls[0], t);
}

function overviewMeta(t: (s: string) => string, name: string, start: number, end: number | undefined) {
  return end === undefined || end < start ? name : name + ' · ' + durationText(end - start, t);
}

function assignmentOverview(task: string, title: string) {
  const text = task.replace(/\s+/gu, ' ').trim();
  if (text === title) return undefined;
  const characters = Array.from(text);
  return characters.length <= 180 ? text : characters.slice(0, 179).join('') + '…';
}

function status(assistant: TimelineAssistant): { mascot: RoppoBotState; label: string } {
  switch (assistant.state) {
    case 'starting':
      return { mascot: 'waiting', label: '等待中' };
    case 'running':
      return { mascot: 'working', label: '执行中' };
    case 'completed':
      switch (assistant.stageReview) {
        case 'awaiting-user': return { mascot: 'waiting', label: '等你确认' };
        case 'stopped': return { mascot: 'idle', label: '已按要求停止' };
        case 'pending': return { mascot: 'waiting', label: '待验收' };
        case 'accept': return { mascot: 'finished', label: '已验收' };
        case 'revise': return { mascot: 'waiting', label: '待修订' };
        case 'superseded': return { mascot: 'idle', label: '旧版本' };
        default: return { mascot: 'finished', label: assistant.collected ? '已回传' : '已完成' };
      }
    case 'failed':
      return { mascot: 'failed', label: '失败' };
    case 'cancelled':
      return { mascot: 'idle', label: '已停止' };
    default:
      return { mascot: 'sleeping', label: '已中断' };
  }
}

export function AgentBranches({
  conversationId,
  assistants = [],
  calls = [],
  start = 0,
  end,
  running = false,
  leadRunning = false,
  rootName: displayRoot,
  primaryUsage,
  totals,
}: {
  conversationId?: string;
  assistants?: TimelineAssistant[];
  calls?: readonly LeadCall[];
  start?: number;
  end?: number;
  running?: boolean;
  leadRunning?: boolean;
  rootName?: string;
  primaryUsage?: ContextReading;
  totals?: TimelineUsage;
}) {
  const [width, setWidth] = useState(0);
  const t = useUiText();
  const rootName = displayRoot ?? t('Roppo 主控');
  const openCall = useOpenCall();
  const [fit, setFit] = useState<boolean>();
  const [showExited, setShowExited] = useState(false);
  const [showGroups, setShowGroups] = useState(false);
  const groupList = useId();
  const exitedList = useId();
  const exited = assistants.filter(row => row.state === 'failed');
  // Stages carry provider-local IDs. Use the host activation for an
  // assistant-specific view instead of guessing a stage-to-call mapping.
  const byAssistant = useMemo(() => {
    const ids = new Map<string, string[]>();
    for (const call of calls) if (call.agentId && visibleCall(call)) {
      const group = ids.get(call.agentId) ?? [];
      group.push(call.id);
      ids.set(call.agentId, group);
    }
    return ids;
  }, [calls]);
  const openAssistant = (row: TimelineAssistant, opener: HTMLButtonElement) => {
    const callIds = byAssistant.get(row.id);
    if (!conversationId || !callIds?.length) return;
    openCall({ conversationId, runId: row.runId, agentId: row.id, callIds,
      callId: callIds.length === 1 ? callIds[0] : undefined }, opener);
  };
  const assistantCalls = (row: TimelineAssistant) => {
    const n = byAssistant.get(row.id)?.length;
    if (!conversationId || !n) return null;
    return (
      <button type="button" className="rp-branch__call-link"
        aria-label={[row.name || row.title, countLabel(n, t)].filter(Boolean).join(' · ')}
        onClick={event => openAssistant(row, event.currentTarget)}>
        {countLabel(n, t)}<ChevronRight size={12} aria-hidden />
      </button>
    );
  };
  const [selectedId, setSelectedId] = useState<string>();
  const [hoveredId, setHoveredId] = useState<string>();
  const [childrenOpen, setChildrenOpen] = useState(true);
  const childRowsId = useId();
  const hasAssistants = assistants.length > 0;
  const motion = useTimelineMotion();
  const lanes = useMemo(() => assistantLanes(assistants), [assistants]);
  const allPeerLinks = useMemo(() => timelinePeerLinks(lanes), [lanes]);
  const { rows: visibleLanes, total, collapsed, toggle } = useAssistantLanes(lanes, childrenOpen, motion);
  const visibleIds = new Set(visibleLanes.map(row => row.id));
  const peerLinks = timelinePeerLinks(visibleLanes, lanes.filter(row => !visibleIds.has(row.id)));
  const leadPeriods = useMemo(
    () => leadTimeline(assistants, calls, start, end),
    [assistants, calls, start, end]
  );
  const parallel = leadPeriods.flatMap(period => period.kind === 'tool' && period.calls.length > 1 ? [period] : []);
  const parallelButton = (period: typeof parallel[number]) => {
    const stats = callStats(period.calls);
    const title = leadTitle(period, t);
    const detail = [title, countsText(stats, t), durationText(stats.span, t)].join(' · ');
    return (
      <button className="rp-branch__call-link" type="button" title={detail} aria-label={detail}
        onClick={event => conversationId && openCall({ conversationId, runId: period.calls[0].runId,
          callIds: period.calls.map(call => call.id) }, event.currentTarget)}>
        {title}
        {parallel.length > 1 && <span>{countsText(stats, t)} · {durationText(stats.span, t)}</span>}
        <ChevronRight size={12} aria-hidden />
      </button>
    );
  };
  const earliest = Math.min(
    start || (hasAssistants ? Infinity : Date.now()),
    ...assistants.map((row) => row.createdAt),
    ...leadPeriods.map((period) => period.start)
  );
  const latest = Math.max(
    earliest,
    end ?? 0,
    ...assistants.map((row) =>
      Math.max(row.collectedAt ?? 0, row.endedAt ?? 0, row.startedAt ?? 0, row.createdAt)
    ),
    ...allPeerLinks.map((link) =>
      Math.max(
        link.sourceIndex === undefined ? 0 : (link.sentAt ?? 0),
        link.targetIndex === undefined ? 0 : (link.deliveredAt ?? 0)
      )
    ),
    ...leadPeriods.map((period) => period.end ?? period.start)
  );
  // Short, completed requests would otherwise be squeezed against the right
  // edge of the fixed 24-second live window, with overlapping hit targets.
  const overview = !(running && motion) && (fit ?? (!running && latest - earliest < timelineWindowMs));
  const { track, ruler, world, epoch, follow, pause, resume, panBy } = useTimelineViewport({
    canFollow: running && motion,
    overview,
    running,
    width,
    earliest,
    latest,
  });
  const entries = useRef(new Map<string, boolean>());
  for (const row of assistants) {
    if (!entries.current.has(row.id)) entries.current.set(row.id, running);
  }

  useLayoutEffect(() => {
    const element = track.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    const observer = new ResizeObserver(measure);
    measure();
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasAssistants, track]);

  const rows = visibleLanes.map(assistant => {
    const state = status(assistant);
    return {
      ...assistant,
      tone: tones[assistant.ordinal % tones.length]!,
      name: assistant.name || assistant.title || assistant.template || t('助手') + ' ' + (assistant.ordinal + 1),
      shortTitle: assistant.shortTitle || assistant.title || t('助手任务'),
      mascot: state.mascot,
      label: t(state.label),
    };
  });
  const selected = rows.find((row) => row.id === selectedId && !row.exiting);
  const activeHover = rows.some(row => row.id === hoveredId && !row.exiting) ? hoveredId : undefined;
  const ancestry: string[] = [];
  for (
    let row = selected;
    row;
    row = row.groupParentIndex === undefined || row.groupParentIndex < 0 ? undefined : rows[row.groupParentIndex]
  ) {
    ancestry.unshift(row.name);
    if (row.groupParentIndex === -1) ancestry.unshift(rootName);
    if (row.groupParentIndex === undefined) ancestry.unshift(t('本轮以外的父任务'));
  }
  const waitingFor = selected?.waitingFor?.map((id) => {
    const peer = [...rows].reverse().find((row) => (row.assistantId ?? row.id) === id);
    return (
      peer?.name ||
      selected.peerEvents?.find((event) => event.to === id)?.recipientName ||
      t('同伴')
    );
  });
  const relativeTime = (at: number) =>
    clock(Math.max(0, Math.floor((at - earliest) / 1000)));
  const windowed = !overview;
  const viewportEnd = latest;
  const span = Math.max(1, viewportEnd - earliest);
  const inset = 7;
  const origin = windowed ? epoch - timelineWindowMs : earliest;
  const horizon = windowed ? epoch + timelineWindowMs * 2 : viewportEnd;
  const worldWidth = windowed ? width * 3 : width;
  const x = (at: number) =>
    windowed
      ? ((at - origin) * width) / timelineWindowMs
      : inset + Math.max(0, width - 2 * inset) * ((at - earliest) / span);
  const visible = (at: number) => at >= origin && at <= horizon;
  const tickCount = width >= 440 ? 5 : width >= 230 ? 4 : 3;
  const tickUnit = windowed || span >= 10_000 ? 1000 : span >= 1000 ? 100 : span >= 100 ? 10 : 1;
  const tickStep = Math.max(1, Math.ceil((windowed ? timelineWindowMs : span) / tickUnit / tickCount)) * tickUnit;
  const firstTick = windowed ? Math.max(0, Math.ceil((origin - earliest) / tickStep) * tickStep) : 0;
  const ticks = Array.from(
    { length: windowed ? tickCount * 3 + 1 : tickCount },
    (_, index) => firstTick + index * tickStep
  ).filter(ms => windowed ? visible(earliest + ms) : x(earliest + ms) < width - 74);
  const height = (rows.length + 1) * laneHeight;
  const contexts = [
    { id: 'lead', name: rootName, tone: 'blue', usage: primaryUsage, exiting: false },
    ...rows.map((row) => ({ ...row, usage: row as ContextReading })),
  ];
  const capacities = new Set(contexts.map((item) => item.usage?.capacity));
  const capacity = capacities.size === 1 ? primaryUsage?.capacity : undefined;

  return (
    <section className="rp-branch" aria-label={t('Agent 协作时间线')}
      style={{ '--rpb-exit-duration': assistantExitMs + 'ms' } as CSSProperties}>
      <div className="rp-branch__body">
        <div className="rp-branch__ruler">
          <span className="rp-branch__ruler-left">{t('Roppo 编队')}</span>
          <div className="rp-branch__ruler-right">
            <div className="rp-branch__ruler-strip" ref={ruler} aria-hidden="true">
              {ticks.map((ms) => (
                <span
                  className="rp-branch__tick"
                  key={ms}
                  data-start={(!windowed && ms === 0) || undefined}
                  style={{ left: x(earliest + ms) }}
                >
                  {tickUnit === 1000 ? clock(ms / 1000) : span >= 1000 ? ms / 1000 + " s" : ms + " ms"}
                </span>
              ))}
            </div>
            {running && motion ? (
              <button
                type="button"
                className="rp-branch__now-badge"
                onClick={
                  follow
                    ? pause
                    : () => {
                        setFit(undefined);
                        resume();
                      }
                }
                title={t(follow ? '暂停实时跟随' : '返回实时时间线')}
              >
                {t(follow ? '实时' : '返回实时')}
              </button>
            ) : (
              <button
                type="button"
                className="rp-branch__now-badge"
                onClick={() => setFit(!overview)}
              >
                {t(overview ? '返回窗口' : '查看全程')}
              </button>
            )}
          </div>
        </div>
        <div className="rp-branch__stage">
          <div className="rp-branch__dock">
            <div className="rp-branch__dock-item is-lead" data-tone="blue">
              <span className="rp-branch__dock-accent" />
              <span className="rp-branch__dock-sprite">
                <span className="roppo-character">
                  <BlobMascot
                    variant="alex"
                    size={64}
                    state={leadRunning ? 'working' : 'idle'}
                    interactive={false}
                  />
                </span>
              </span>
              <span className="rp-branch__dock-meta">
                <span className="rp-branch__dock-name" title={rootName}>
                  {rootName}
                </span>
                <span className="rp-branch__dock-sub">
                  {t(running && !leadRunning ? '已回复' : '调度')}
                </span>
              </span>
              {total > 0 && (
                <button
                  type="button"
                  className="rp-branch__child-toggle"
                  aria-controls={childRowsId}
                  aria-expanded={childrenOpen}
                  aria-label={t(childrenOpen ? '收起子智能体' : '展开子智能体')}
                  title={t(childrenOpen ? '收起 {n} 个子智能体' : '展开 {n} 个子智能体').replace('{n}', String(total))}
                  onClick={() => { setHoveredId(undefined); setChildrenOpen(value => !value); }}
                >
                  <ChevronDown size={13} aria-hidden="true" />
                </button>
              )}
            </div>
            <div id={childRowsId} hidden={!childrenOpen}>
            {rows.map((row) => (
              <div
                key={row.id}
                data-tone={row.tone}
                data-depth={row.depth}
                style={{ '--rpb-depth': Math.min(3, Math.max(0, row.depth - 1)) } as CSSProperties}
                data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                data-exit={row.exiting ? '' : undefined}
                className={
                  'rp-branch__dock-item' +
                  (row.state === 'running' ? ' is-busy' : '') +
                  (activeHover === row.id || selected?.id === row.id ? ' is-hot' : '')
                }
                onMouseEnter={() => setHoveredId(row.id)}
                onMouseLeave={() => setHoveredId(undefined)}
                onFocus={() => setHoveredId(row.id)}
                onBlur={() => setHoveredId(undefined)}
              >
                <button type="button" className="rp-branch__dock-select" title={row.task}
                  disabled={row.exiting} aria-expanded={selected?.id === row.id}
                  onClick={() => setSelectedId((id) => (id === row.id ? undefined : row.id))}>
                <span className="rp-branch__dock-accent" aria-hidden="true" />
                <span className="rp-branch__dock-sprite">
                  <span className="roppo-character">
                    <BlobMascot
                      variant={row.variant}
                      size={64}
                      state={row.mascot}
                      interactive={false}
                    />
                  </span>
                </span>
                <span className="rp-branch__dock-meta">
                  <span className="rp-branch__dock-name" title={row.name}>
                    {row.name}
                  </span>
                  <span className="rp-branch__dock-sub">{row.label}</span>
                  {!!row.todo?.steps.length && (
                    <span className="rp-branch__dock-todos" title={t('查看子智能体清单')}>
                      <ListChecks size={11} aria-label={t('任务清单')} />
                      {row.todo.steps.filter(step => step.state === 'completed').length}/{row.todo.steps.length}
                    </span>
                  )}
                </span>
                </button>
                {row.childCount > 0 && !row.exiting && (
                  <button type="button" className="rp-branch__child-toggle" aria-expanded={!collapsed.has(row.id)}
                    aria-label={t(collapsed.has(row.id) ? '展开 {name} 的子智能体' : '收起 {name} 的子智能体').replace('{name}', () => row.name)}
                    onClick={() => { setHoveredId(undefined); toggle(row.id); }}>
                    <ChevronDown size={13} aria-hidden="true" />
                  </button>
                )}
              </div>
            ))}
            </div>
          </div>
          <TimelineTrack
            track={track}
            height={height}
            following={follow}
            panBy={panBy}
            pannable={!overview}
            label={t('协作泳道，按左右方向键滑动。')}
          >
            {!!width && (
              <div className="rp-branch__clip" ref={world} style={{ width: worldWidth }}>
                <div className="rp-branch__grid" aria-hidden="true">
                  {ticks.map((ms) => (
                    <i key={ms} style={{ left: x(earliest + ms) }} />
                  ))}
                </div>
                <svg
                  className="rp-branch__lines"
                  width={worldWidth}
                  height={height}
                  viewBox={`0 0 ${worldWidth} ${height}`}
                  aria-hidden="true"
                >
                  <line
                    className="rp-branch__rail"
                    data-tone="blue"
                    x1={x(Math.max(origin, earliest))}
                    x2={x(running ? horizon : Math.min(horizon, latest))}
                    y1={leadY}
                    y2={leadY}
                  />
                  {rows.map((row) => {
                    const y = laneY(row.index);
                    const parentY = row.parentIndex === undefined ? undefined : laneY(row.parentIndex);
                    const fork = x(row.createdAt);
                    const activeStart = x(row.startedAt ?? row.endedAt ?? horizon);
                    const activeEnd = x(row.endedAt ?? horizon);
                    const join =
                      row.collectedAt === undefined || !visible(row.collectedAt)
                        ? undefined
                        : x(row.collectedAt);
                    return (
                      <g
                        className="rp-branch__g"
                        key={row.id}
                        data-tone={row.tone}
                        data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                        data-exit={row.exiting ? '' : undefined}
                        data-hot={activeHover === row.id || selected?.id === row.id ? '' : undefined}
                        data-faded={activeHover && activeHover !== row.id ? '' : undefined}
                      >
                        {parentY !== undefined && visible(row.createdAt) && (
                          <path
                            className="rp-branch__curve"
                            d={`M ${fork} ${parentY} V ${y - 8} Q ${fork} ${y} ${fork + 6} ${y}`}
                          />
                        )}
                        {activeStart >= 0 && (
                          <line
                            className="rp-branch__rail"
                            data-wait=""
                            x1={Math.max(0, fork + 6)}
                            x2={Math.max(0, fork + 6, activeStart)}
                            y1={y}
                            y2={y}
                          />
                        )}
                        {activeEnd > Math.max(0, activeStart) && (
                          <line
                            className="rp-branch__rail"
                            x1={Math.max(0, activeStart)}
                            x2={activeEnd}
                            y1={y}
                            y2={y}
                          />
                        )}
                        {parentY !== undefined && join !== undefined && (
                          <path
                            className="rp-branch__curve rp-branch__return-path"
                            d={`M ${Math.max(0, activeEnd)} ${y} H ${Math.max(0, activeEnd, join - 6)} Q ${join} ${y} ${join} ${y - 8} V ${parentY}`}
                          />
                        )}
                        {row.endedAt !== undefined && visible(row.endedAt) && (
                          <circle
                            className="rp-branch__end"
                            cx={activeEnd}
                            cy={y}
                            r={3}
                            data-result={row.state}
                          />
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="rp-branch__markers">
                  {branchPoints(rows, 'createdAt')
                    .filter((point) => visible(point.at))
                    .map(({ at, parent }) => (
                      <span
                        key={parent + ':' + at}
                        className="rp-branch__fork-node"
                        data-tone={rows[parent]?.tone ?? 'blue'}
                        style={{ left: x(at), top: laneY(parent) }}
                        aria-hidden="true"
                      />
                    ))}
                  {branchPoints(rows, 'collectedAt')
                    .filter((point) => visible(point.at))
                    .map(({ at, parent, count }) => (
                      <span
                        key={parent + ':' + at}
                        className="rp-branch__return-dot"
                        title={(rows[parent]?.name ?? rootName) + ' · ' + t('已读取') + ' · ' + count}
                        style={{ left: x(at), top: laneY(parent) }}
                      >
                        <Check size={9} strokeWidth={2.6} aria-hidden="true" />
                      </span>
                    ))}
                </div>
                <TimelinePeerLinks
                  links={peerLinks}
                  rows={rows}
                  x={x}
                  y={laneY}
                  from={origin}
                  until={horizon}
                  time={relativeTime}
                />
                <div
                  className="rp-branch__lane"
                  data-lead=""
                  style={{ top: 0, height: laneHeight }}
                  data-faded={activeHover ? '' : undefined}
                >
                  {leadPeriods.map((period) => {
                    const stop = period.end ?? (leadRunning ? horizon : latest);
                    if (stop < origin || period.start > horizon || stop < period.start) return null;
                    const left = Math.max(0, x(period.start));
                    const right = Math.min(worldWidth, x(stop));
                    const title = leadTitle(period, t);
                    const group = period.kind === 'tool' ? period.calls : [];
                    const items = group.filter(visibleCall);
                    const stats = callStats(group);
                    const targets = group.length > 1 ? group.slice(0, 4).map(call => leadToolTitle(call, t)).join(' · ') +
                      (group.length > 4 ? ' …' : '') : '';
                    const detail = [countsText(stats, t), targets].filter(Boolean).join(' · ');
                    const meta = overviewMeta(t, rootName, period.start, group.length && stats.span === undefined ? undefined : period.end);
                    const widthPx = Math.max(2, right - left);
                    const props = {
                      className: 'rp-branch__block',
                      'data-tone': 'blue',
                      'data-overview-title': title,
                      'data-overview-meta': meta,
                      'data-overview-detail': detail || undefined,
                      'data-live': leadRunning && period.end === undefined ? '' : undefined,
                      'data-failed': stats.attention === group.length && stats.attention && !stats.counts.partial ? '' : undefined,
                      'data-partial': stats.counts.partial || (stats.attention && stats.attention < group.length) ? '' : undefined,
                      'data-short': widthPx < 36 ? '' : undefined,
                      style: { left, width: widthPx },
                    };
                    const text = <span className="rp-branch__block-label">{title}</span>;
                    if (!conversationId || !items.length) return <span key={period.id} {...props} tabIndex={0}>{text}</span>;
                    return (
                      <button key={period.id} type="button" {...props}
                        aria-label={[title, detail, meta, t('查看调用详情')].filter(Boolean).join(' · ')}
                        onClick={event => openCall({ conversationId, runId: items[0].runId,
                          ...(items.length > 1 ? { callIds: items.map(call => call.id) } : { callId: items[0].id }) }, event.currentTarget)}>
                        {text}
                      </button>
                    );
                  })}
                </div>
                {rows.map((row) => {
                  const end = row.endedAt ?? horizon;
                  if (row.startedAt === undefined) return null;
                  const start = row.startedAt;
                  const hasCalls = conversationId && byAssistant.has(row.id);
                  const stages = (row.stages ?? []).filter(
                    (stage) => stage.at >= start && stage.at <= end
                  );
                  const segments = [
                    { id: 'assignment', at: start, title: row.shortTitle },
                    ...stages.map((stage) => ({
                      ...stage,
                      title: stageTitle(stage, t),
                    })),
                  ];
                  return (
                    <div
                      className="rp-branch__lane"
                      key={row.id}
                      data-enter={!row.exiting && entries.current.get(row.id) ? '' : undefined}
                      data-exit={row.exiting ? '' : undefined}
                      data-faded={activeHover && activeHover !== row.id ? '' : undefined}
                      style={{ top: (row.index + 1) * laneHeight, height: laneHeight }}
                    >
                      {segments.map((segment, index) => {
                        const stop = segments[index + 1]?.at ?? end;
                        if (
                          stop < origin ||
                          segment.at > horizon ||
                          (stop === segment.at && index < segments.length - 1)
                        ) {
                          return null;
                        }
                        if (
                          index === 0 &&
                          segments.length > 1 &&
                          (stop - segment.at < 120 || segment.title === segments[1]!.title)
                        ) {
                          return null;
                        }
                        const left = Math.max(0, x(segment.at));
                        const right = Math.min(worldWidth, x(stop));
                        return (
                          <button
                            type="button"
                            key={segment.id}
                            className="rp-branch__block"
                            disabled={row.exiting}
                            data-short={right - left < 36 ? '' : undefined}
                            aria-label={[row.name, segment.title, t(hasCalls ? '查看该智能体的调用' : '查看智能体任务')].join(' · ')}
                            onClick={event => hasCalls ? openAssistant(row, event.currentTarget) : setSelectedId(row.id)}
                            data-tone={row.tone}
                            data-overview-title={segment.title}
                            data-overview-meta={overviewMeta(
                              t, row.name,
                              segment.at,
                              segments[index + 1]?.at ?? row.endedAt
                            )}
                            data-overview-detail={
                              index === 0 ? assignmentOverview(row.task, segment.title) : undefined
                            }
                            data-live={
                              row.state === 'running' && index === segments.length - 1
                                ? ''
                                : undefined
                            }
                            data-failed={
                              row.state === 'failed' && index === segments.length - 1
                                ? ''
                                : undefined
                            }
                            style={{ left, width: Math.max(2, right - left) }}
                          >
                            <span className="rp-branch__block-label">{segment.title}</span>
                          </button>
                        );
                      })}
                    </div>
                  );
                })}
              </div>
            )}
            {follow && <div className="rp-branch__now-line" aria-hidden="true" />}
          </TimelineTrack>
        </div>
        <div className="rp-branch__activity">
          <CallSummary conversationId={conversationId} calls={calls} breakdown />
          {conversationId && parallel.length === 1 && parallelButton(parallel[0])}
          {conversationId && parallel.length > 1 && (
            <button className="rp-branch__call-link" type="button" aria-expanded={showGroups}
              aria-controls={groupList} onClick={() => setShowGroups(value => !value)}>
              {t('并行组 · {n}').replace('{n}', String(parallel.length))}
              <ChevronDown size={12} aria-hidden />
            </button>
          )}
          {exited.length > 0 && (
            <button type="button" className="rp-branch__call-link" aria-expanded={showExited}
              aria-controls={exitedList} onClick={() => setShowExited(value => !value)}>
              {t('已退出的助手 · {n}').replace('{n}', String(exited.length))}
              <ChevronDown size={12} aria-hidden="true" />
            </button>
          )}
        </div>
        {conversationId && parallel.length > 1 && (
          <ol className="rp-branch__groups" id={groupList} hidden={!showGroups}>
            {parallel.map(period => <li key={period.id}>{parallelButton(period)}</li>)}
          </ol>
        )}
        {exited.length > 0 && (
          <ul className="rp-branch__exited" id={exitedList} hidden={!showExited}>
            {exited.map(row => (
              <li key={row.id}>
                <span>{row.name ?? row.title ?? row.template ?? t('子智能体')} · {t('失败')}</span>
                <span>{row.shortTitle || row.task}</span>
                {!!row.stages?.length && <span className="rp-branch__failure">{stageTitle(row.stages.at(-1)!, t)}</span>}
                {assistantCalls(row)}
              </li>
            ))}
          </ul>
        )}
      </div>
      {selected && (
        <div className="rp-branch__details">
          <strong>{selected.task}</strong>
          {assistantCalls(selected)}
          <p>{ancestry.join(' › ')}</p>
          {selected.dependencies?.length ? (
            <p>
              {t('前置任务')}{' '}
              {selected.dependencies
                .map((id) => rows.find((row) => row.id === id)?.name)
                .filter(Boolean)
                .join('、')}
            </p>
          ) : null}
          <p>
            {selected.label}
            {selected.blocked && ' · ' + t('需要协调')}
          </p>
          {!!waitingFor?.length && <p>{t('等待回复')} {waitingFor.join('、')}</p>}
          <PeerHistory
            links={peerLinks}
            rows={rows}
            selected={selected.index}
            time={relativeTime}
          />
          {!!selected.stages?.length && (
            <ol>
              {selected.stages.map((stage) => (
                <li key={stage.id}>{stageTitle(stage, t)}</li>
              ))}
            </ol>
          )}
          {selected.error && <p>{selected.error}</p>}
          {!!selected.todo?.steps.length && (
            <RoppoTodoList key={selected.todo.id} todo={selected.todo} label={t('子智能体清单')} initiallyOpen />
          )}
        </div>
      )}
      <footer className="rp-branch__ctx">
        <div className="rp-branch__ctx-head">
          <span className="rp-branch__ctx-title">{t('上下文隔离')}</span>
          <span className="rp-branch__ctx-right">
            {capacity != null && (
              <span className="rp-branch__ctx-limit">{compact(capacity)} {t('窗口/节点')}</span>
            )}
          </span>
        </div>
        <ul className="rp-branch__ctx-grid">
          {contexts.map(({ id, name, tone, usage, exiting }) => {
            const knownCapacity = !!usage?.capacity && usage.capacity > 0;
            const fill =
              usage?.inputTokens == null
                ? 0
                : knownCapacity
                  ? Math.min(1, usage.inputTokens / usage.capacity!)
                  : 1;
            return (
              <li key={id} data-tone={tone} data-exit={exiting ? '' : undefined}
                data-faded={activeHover && activeHover !== id ? '' : undefined}>
                <span className="rp-branch__ctx-swatch" aria-hidden="true" />
                <span className="rp-branch__ctx-name" title={name}>
                  {name}
                </span>
                <span className="rp-branch__ctx-bar" aria-hidden="true">
                  <i style={{ transform: `scaleX(${fill})` }} />
                </span>
                <span
                  className="rp-branch__ctx-num"
                  data-full={knownCapacity && fill >= 0.85 ? '' : undefined}
                  title={usage?.inputTokens == null ? t('尚未上报用量') : String(usage.inputTokens)}
                >
                  {usage?.inputTokens == null ? '—' : compact(usage.inputTokens)}
                </span>
              </li>
            );
          })}
        </ul>
        {totals?.totalTokens != null && <div className="rp-branch__usage">
          <span title={totals.totalTokens.toLocaleString()}>
            {t(totals.partial ? '已上报' : '本次累计')} {compact(totals.totalTokens)} Token
          </span>
          {totals.uncachedInputTokens != null && <span title={totals.uncachedInputTokens.toLocaleString()}>
            {t('未缓存输入')} {compact(totals.uncachedInputTokens)}
          </span>}
          {totals.cachePercent != null && <span className="rp-branch__cache-pill">
            {t('缓存命中')} {totals.cachePercent.toFixed(2)}%
          </span>}
        </div>}
      </footer>
    </section>
  );
}
