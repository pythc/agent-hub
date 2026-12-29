import { toolActionTitle } from '../../live/call-labels';
import { CallLink, CallSummary } from './CallLink';
import { useUiText } from '../../live/interfaceText';
import { durationText, visibleCall, type ProcessDuration } from '../../live/call-summary';
import { useInterfacePreferences } from '../../live/interfacePreferences';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  ChevronRight,
  Code2,
  FilePenLine,
  FolderOpen,
  GitFork,
  Globe,
  Image as ImageIcon,
  ListChecks,
  Plug,
  Search,
  TerminalSquare,
  Wrench,
} from 'lucide-react';
import github from '../../assets/brands/github-black.svg';
import docker from '../../assets/brands/docker-docs.png';
import gitlab from '../../assets/brands/gitlab-docs.png';
import slack from '../../assets/brands/slack.png';
import feishu from '../../assets/brands/feishu.ico';
import linear from '../../assets/brands/linear.svg';
import notion from '../../assets/brands/notion.ico';
import { AgentAvatar } from '../../../../shared/agent-avatar';
import { ChatMarkdown } from './ChatMarkdown';
import { CopyButton } from './CopyButton';
import { MessageAttachments } from './MessageAttachments';
import type { ChatMessageAttachment } from '../../data/bots';
import type { OpenWorkspaceReference } from './InlineLink';
import { groupProcessEntries, type ProcessToolEntry, type ProcessToolGroup } from './process-groups';

export interface WebTraceSource {
  host: string;
  url: string;
  title?: string;
}

export interface WebActivity {
  kind: 'search' | 'read';
  queryCount?: number;
  sources: WebTraceSource[];
}

export interface PreservedToolCall {
  id: string;
  name: string;
  kind?: 'tool' | 'status';
  state: 'running' | 'completed' | 'failed' | 'interrupted';
  permission?: 'pending' | 'denied' | 'uncertain' | 'cancelled';
  reported?: true;
  nativeBatch?: import('../../live/call-details').CallDetail['nativeBatch'];
  startedAt?: number;
  endedAt?: number;
  runId?: string;
  action?: string;
  target?: string;
  workerName?: string;
  shellCommand?: string;
  analysisImages?: ChatMessageAttachment[];
  trace?: {
    kind?: 'read' | 'search' | 'command' | 'website' | 'edit';
    label?: string;
    sites?: string[];
    webActivity?: WebActivity;
  };
}

export type PreservedProcessEntry =
  | {
      key: string;
      kind: 'commentary';
      text: string;
      streamStatus?: string;
      at?: number;
    }
  | {
      key: string;
      kind: 'tool';
      actorLabel?: string;
      call: PreservedToolCall;
      at?: number;
    }
  | {
      key: string;
      kind: 'agents';
      agents: Array<{ id: string; name: string; skinIndex?: number }>;
      at?: number;
    };

export function SiteMark({ host }: { host: string }) {
  const match = (d: string) => host === d || host.endsWith('.' + d);
  if (match('github.com')) {
    return <img src={github} alt="" width={13} height={13} />;
  }
  if (match('docker.com')) return <img src={docker} alt="" width={14} height={14} />;
  if (match('gitlab.com')) return <img src={gitlab} alt="" width={14} height={14} />;
  if (match('slack.com')) return <img src={slack} alt="" width={14} height={14} />;
  if (match('feishu.cn') || match('larksuite.com')) {
    return <img src={feishu} alt="" width={14} height={14} />;
  }
  if (match('linear.app')) return <img src={linear} alt="" width={14} height={14} />;
  if (match('notion.so') || match('notion.site')) {
    return <img src={notion} alt="" width={14} height={14} />;
  }
  return <Globe size={13} />;
}

function SiteMarks({ sites }: { sites: string[] }) {
  return (
    <span className="process-marks process-sites" aria-hidden="true">
      {sites.slice(0, 4).map((host, index) => (
        <SiteMark key={host + index} host={host} />
      ))}
    </span>
  );
}

function AgentCreation({
  agents,
}: {
  agents: Array<{ id: string; name: string; skinIndex?: number }>;
}) {
  const t = useUiText();
  const names = agents.map((a) => a.name);
  return (
    <div className="process-line process-created">
      <span className="process-marks" aria-hidden="true">
        {agents.map(agent => (
          <AgentAvatar key={agent.id} id={agent.id} kind="worker" variant={agent.skinIndex} size={21} />
        ))}
      </span>
      <span className="process-names" title={names.join('、')}>
        {names.join('、')}
      </span>
      <span>{t('智能体已创建')}</span>
    </div>
  );
}

const visibleSources = 6;

interface GroupDisclosure {
  id: string;
  open: boolean;
  toggle: () => void;
}

function ProcessFold({ id, open, overview, children }: {
  id?: string;
  open: boolean;
  overview?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div
      id={id}
      className={overview ? 'process-fold process-overview' : 'process-fold'}
      data-open={open}
      aria-hidden={!open}
      {...(!open && { inert: '' })}
    >
      <div>{children}</div>
    </div>
  );
}

export function WebActivityStep({
  activity,
  actor,
  open,
  toggle,
  group,
  showDetails,
  callLink,
}: {
  activity: WebActivity;
  actor?: string;
  open: boolean;
  toggle: () => void;
  group?: GroupDisclosure;
  showDetails?: boolean;
  callLink?: React.ReactNode;
}) {
  const id = useId();
  const t = useUiText();
  const searching = activity.kind === 'search';
  const count = activity.sources.length;
  const hidden = count - visibleSources;
  const label = searching ? t('找到 {n} 个网站').replace('{n}', String(count)) : t('读取网页');
  const Icon = searching ? Search : BookOpen;
  const detail = [
    actor,
    searching && showDetails && activity.queryCount
      ? t('搜索了 {n} 次').replace('{n}', String(activity.queryCount))
      : null,
  ]
    .filter(Boolean)
    .join(' ');
  const canExpand = group || (searching ? hidden > 0 : count > 0);
  const controlled = [count > 0 ? id : undefined, group?.id].filter(Boolean).join(' ');
  const sources = (
    searching && !open ? activity.sources.slice(0, visibleSources) : activity.sources
  ).map((source, index) => (
    <a
      key={source.host + source.url + index}
      className="process-source"
      href={source.url}
      target="_blank"
      rel="noreferrer"
      title={source.title ?? source.host}
    >
      <span className="process-source-mark" aria-hidden="true">
        <SiteMark host={source.host} />
      </span>
      <span>{source.host}</span>
    </a>
  ));

  const summary = (
    <>
      <Icon size={15} aria-hidden="true" />
      <span className="process-web-label">
        {label}
        {detail && <small>{detail}</small>}
      </span>
    </>
  );

  return (
    <div className="process-web" data-operation={activity.kind}>
      <div className="process-call">
        {canExpand ? (
          <button
            className="process-line"
            type="button"
            onClick={group?.toggle ?? toggle}
            aria-expanded={group?.open ?? open}
            aria-controls={controlled}
          >
            {summary}
          </button>
        ) : (
          <div className="process-line">{summary}</div>
        )}
        {callLink}
      </div>

      {searching && count > 0 && (
        <ProcessFold id={id} open={group?.open ?? true}>
          <div className="process-source-list">
            {sources}
            {hidden > 0 && (
              <button
                className="process-source process-source-more"
                type="button"
                aria-expanded={open}
                aria-controls={id}
                onClick={toggle}
              >
                {open ? t('收起网站') : t('还有 {n} 个').replace('{n}', String(hidden))}
              </button>
            )}
          </div>
        </ProcessFold>
      )}

      {!searching && count > 0 && (
        <ProcessFold id={id} open={open}>
          <div className="process-source-list">{sources}</div>
        </ProcessFold>
      )}
    </div>
  );
}

function operationIcon(call: PreservedToolCall) {
  const kind = call.trace?.kind;
  if (call.name === 'browser_capture' || call.action === 'screenshot' || call.name === 'chat_send_images') return ImageIcon;
  if (kind === 'website') return Globe;
  if (call.shellCommand || kind === 'command') return TerminalSquare;
  if (kind === 'search' || /search$/.test(call.name)) return Search;
  if (kind === 'read' || /read$/.test(call.name)) return BookOpen;
  if (kind === 'edit' || ['direct_edit', 'file_patch'].includes(call.name)) {
    return FilePenLine;
  }
  if (call.name === 'workspace_terminal') return TerminalSquare;
  if (call.name === 'direct_list') return FolderOpen;
  if (call.name.includes('browser') || call.name.startsWith('opencode/web')) {
    return Globe;
  }
  if (call.name === 'connector_tool_call') return Plug;
  if (call.name === 'code_mode') return Code2;
  if (call.name === 'direct_delegate' || call.name === 'agent_spawn') {
    return GitFork;
  }
  return call.kind === 'status' ? ListChecks : Wrench;
}

function ToolStep({
  call,
  open,
  toggle,
  group,
  showDetails,
  callLink,
}: {
  call: PreservedToolCall;
  open: boolean;
  toggle: () => void;
  group?: GroupDisclosure;
  showDetails: boolean;
  callLink?: React.ReactNode;
}) {
  const id = useId();
  const t = useUiText();
  const working = call.state === 'running';
  const [visited, setVisited] = useState(false);
  const sites = call.trace?.sites;
  const command = call.shellCommand;
  const action = toolActionTitle(call);
  const target = sites?.join('、') || call.trace?.label || call.target;
  const readableTarget = call.name === 'connector_tool_call' ? target?.replace(/ · /g, ' ') : target;
  let label = [t(action), readableTarget || (action === '调用工具' ? call.action || call.name : undefined)].filter(Boolean).join(' ');
  if (command) label = command.replace(/\r\n?|\n/g, ' ');
  else if (call.name === 'chat_skill_load' && readableTarget) label = t('加载{skill}技能').replace('{skill}', () => readableTarget);
  else if (call.name === 'connector_tool_call' && call.analysisImages?.length && !sites?.length) label = t('读取连接器图片');
  const Icon = operationIcon(call);

  const details: [string, string][] = [['工具', call.name]];
  if (command) {
    details.push(['命令', command]);
  } else if (call.trace?.label) {
    details.push([
      call.trace.kind === 'command' ? '命令' : '目标',
      readableTarget ?? call.trace.label,
    ]);
  }
  if (call.workerName) details.push(['执行者', call.workerName]);
  if (sites?.length) details.push(['站点', sites.join('\n')]);

  return (
    <>
      <div className="process-call">
        <button
          className="ah-rv-row process-line"
          type="button"
          aria-expanded={group?.open ?? open}
          aria-controls={group ? `${id} ${group.id}` : id}
          onClick={() => {
            if (!open) setVisited(true);
            (group?.toggle ?? toggle)();
          }}
          title={command || label}
        >
          {sites?.length ? (
            <SiteMarks sites={sites} />
          ) : (
            <Icon size={15} aria-hidden="true" />
          )}
          <span className={'process-label' + (command ? ' process-command' : '') + (working ? ' process-sheen' : '')}>
            {label}
          </span>
        </button>
        {showDetails && callLink}
      </div>
      <ProcessFold id={id} open={open}>
        {(visited || open) && (
          <div className="process-detail">
            <dl>
              {details.map(([name, value]) => (
                <div key={name}>
                  <dt>{t(name)}</dt>
                  <dd>{value}</dd>
                  <CopyButton value={value} label={t('复制{field}').replace('{field}', t(name))} />
                </div>
              ))}
            </dl>
            {!showDetails && callLink}
          </div>
        )}
      </ProcessFold>
    </>
  );
}

function ToolGroupRow({
  conversationId,
  showDetails,
  item,
  openStepKey,
  selectStep,
  openImage,
}: {
  conversationId?: string;
  showDetails: boolean;
  item: ProcessToolGroup;
  openStepKey?: string;
  selectStep: (key: string | undefined) => void;
  openImage?: (file: ChatMessageAttachment) => void;
}) {
  const id = useId();
  const row = useRef<HTMLLIElement>(null);
  const [revealedAfter, setRevealedAfter] = useState<string>();
  const foldAfter = item.secondary.length ? item.closedBy : undefined;
  const open = !foldAfter || revealedAfter === foldAfter;
  const group = foldAfter ? {
    id, open,
    toggle: () => {
      setRevealedAfter(open ? undefined : foldAfter);
      selectStep(open ? undefined : item.primary.key);
    },
  } : undefined;

  useLayoutEffect(() => {
    const node = row.current;
    if (!open && node?.contains(document.activeElement)) {
      node.querySelector<HTMLButtonElement>('button.process-line')?.focus({ preventScroll: true });
    }
  }, [open]);

  const step = (entry: ProcessToolEntry, disclosure?: GroupDisclosure) => {
    const selected = open && openStepKey === entry.key;
    const web = entry.call.trace?.webActivity;
    const props = {
      open: selected,
      toggle: () => selectStep(openStepKey === entry.key ? undefined : entry.key),
      group: disclosure,
      showDetails,
      // Expanding website sources alone isn't a request for call metrics.
      callLink: (showDetails || (selected && !web)) && <CallLink conversationId={conversationId}
        calls={disclosure && !disclosure.open ? [entry.call, ...item.secondary.map(value => value.call)] : [entry.call]} />,
    };
    return (
      <>
        {web ? <WebActivityStep activity={web} actor={entry.actorLabel} {...props} />
          : <ToolStep call={entry.call} {...props} />}
        {openImage && !!entry.call.analysisImages?.length && (
          <ProcessFold open={disclosure?.open ?? true}>
            <div className="process-images">
              <MessageAttachments files={entry.call.analysisImages} openImage={openImage} />
            </div>
          </ProcessFold>
        )}
      </>
    );
  };

  return (
    <li className="ah-rv-row-wrap" data-arrival="true" ref={row}>
      {step(item.primary, group)}
      {item.secondary.length > 0 && (
        <ProcessFold id={id} open={open}>
          <ol className="process-list process-secondary-steps">
            {item.secondary.map(entry => (
              <li key={entry.key} className="ah-rv-row-wrap" data-arrival="true">{step(entry)}</li>
            ))}
          </ol>
        </ProcessFold>
      )}
    </li>
  );
}

export function ThinkingActivityCard({
  conversationId,
  entries,
  running = false,
  elapsedSeconds,
  duration,
  openReference,
  openImage,
}: {
  entries: PreservedProcessEntry[];
  running?: boolean;
  elapsedSeconds?: number;
  duration?: ProcessDuration;
  conversationId?: string;
  openReference?: OpenWorkspaceReference;
  openImage?: (file: ChatMessageAttachment) => void;
}) {
  // Roppo behavior: expanded while the run is live, collapsed once it ends,
  // unless the reader has made an explicit choice for the current state.
  const [choice, setChoice] = useState<{ running: boolean; open: boolean }>();
  const [details, setDetails] = useState(false);
  const [openStepKey, setOpenStepKey] = useState<string | undefined>(undefined);
  const [visited, setVisited] = useState(false);
  const id = useId();
  const detailsId = useId();
  const items = useMemo(() => groupProcessEntries(entries), [entries]);

  const t = useUiText();
  const { detailed } = useInterfacePreferences();
  const expanded = choice?.running === running ? choice.open : running || detailed;

  useEffect(() => {
    if (expanded) setVisited(true);
    else {
      setDetails(false);
      setOpenStepKey(undefined);
    }
  }, [expanded]);

  if (!entries.length) {
    return running ? (
      <div className="turn-process">
        <span className="process-sheen">{t('正在思考')}</span>
      </div>
    ) : null;
  }

  const ms = duration?.ms ?? (elapsedSeconds === undefined ? undefined : elapsedSeconds * 1000);
  const scope = duration?.scope === 'tools' ? '工具跨度' : duration?.scope === 'foreground' ? '前台用时' : '本轮用时';
  const hasCalls = conversationId && entries.some(entry =>
    entry.kind === 'tool' && entry.call.runId && visibleCall(entry.call));
  const hasTime = !running && ms !== undefined;

  return (
    <section className="turn-process ah-thinking-compact">
      <div className="process-headline">
        <button
          type="button"
          className="process-heading ah-thinking-head"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={() => setChoice({ running, open: !expanded })}
        >
          <span className={running ? 'process-sheen' : undefined}>{t('执行过程')}</span>
          <ChevronRight
            size={13}
            className="process-chevron"
            aria-hidden="true"
          />
        </button>
        {expanded && (hasCalls || hasTime) && (
          <button type="button" className="process-details-toggle" aria-expanded={details}
            aria-controls={detailsId} onClick={() => setDetails(value => !value)}>
            {t(hasCalls ? '调用详情' : '执行详情')}
            <ChevronRight size={13} className="process-chevron" aria-hidden="true" />
          </button>
        )}
      </div>

      <ProcessFold id={id} overview open={expanded}>
        {(expanded || visited) && (
          <ProcessFold id={detailsId} open={details}>
            <div className="process-metrics">
              {details && hasTime && <span>{t(scope)} {durationText(ms, t)}</span>}
              {details && hasCalls && (
                <CallSummary conversationId={conversationId} breakdown
                  calls={entries.flatMap(entry => entry.kind === 'tool' && entry.call.runId ? [entry.call] : [])} />
              )}
            </div>
          </ProcessFold>
        )}
        {(expanded || visited) && (
          <ol className="process-list">
            {items.map((entry) => {
              if (entry.kind === 'tools') {
                return <ToolGroupRow key={entry.key} conversationId={conversationId} showDetails={details}
                  item={entry} openStepKey={openStepKey} selectStep={setOpenStepKey} openImage={openImage} />;
              }

              if (entry.kind === 'agents') {
                return (
                  <li key={entry.key} data-arrival="true">
                    <AgentCreation agents={entry.agents} />
                  </li>
                );
              }

              return (
                <li key={entry.key} data-arrival="true" className="process-commentary">
                  <ChatMarkdown text={entry.text} streamStatus={entry.streamStatus} openReference={openReference} />
                </li>
              );
            })}
          </ol>
        )}
      </ProcessFold>
    </section>
  );
}
