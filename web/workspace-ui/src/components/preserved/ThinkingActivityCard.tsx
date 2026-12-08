import React, { useEffect, useId, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronRight,
  Code2,
  Copy,
  FilePenLine,
  FolderOpen,
  GitFork,
  Globe,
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
import sagePortrait from '../../assets/roppo/worker-sage.webp';
import bluePortrait from '../../assets/roppo/worker-blue.webp';
import clayPortrait from '../../assets/roppo/worker-clay.webp';
import stonePortrait from '../../assets/roppo/worker-stone.webp';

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
  state: 'running' | 'completed' | 'failed';
  target?: string;
  workerName?: string;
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

function CopyButton({ value, label }: { value: string; label?: string }) {
  const [state, setState] = useState<'idle' | 'copied'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleCopy = async () => {
    window.clearTimeout(timer.current);
    try {
      await navigator.clipboard?.writeText(value);
    } catch {
      // ignore in sandboxed contexts
    }
    setState('copied');
    timer.current = window.setTimeout(() => setState('idle'), 2000);
  };

  const caption = state === 'copied' ? '已复制' : label ?? '复制';
  return (
    <button
      type="button"
      className="copy-button"
      data-state={state}
      aria-label={caption}
      title={caption}
      onClick={() => void handleCopy()}
    >
      {state === 'copied' ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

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
      {sites.slice(0, 4).map((host) => (
        <SiteMark key={host} host={host} />
      ))}
    </span>
  );
}

const workerPortraits = [sagePortrait, bluePortrait, clayPortrait, stonePortrait];

function AgentCreation({
  agents,
}: {
  agents: Array<{ id: string; name: string; skinIndex?: number }>;
}) {
  const names = agents.map((a) => a.name);
  return (
    <div className="process-line process-created">
      <span className="process-marks" aria-hidden="true">
        {agents.map((agent, idx) => (
          <img
            key={agent.id}
            src={workerPortraits[(agent.skinIndex ?? idx) % workerPortraits.length]}
            alt=""
            width={21}
            height={21}
            style={{ objectFit: 'contain' }}
          />
        ))}
      </span>
      <span className="process-names" title={names.join('、')}>
        {names.join('、')}
      </span>
      <span>智能体已创建</span>
    </div>
  );
}

const visibleSources = 6;

export function WebActivityStep({
  activity,
  actor,
  open,
  toggle,
}: {
  activity: WebActivity;
  actor?: string;
  open: boolean;
  toggle: () => void;
}) {
  const id = useId();
  const searching = activity.kind === 'search';
  const count = activity.sources.length;
  const hidden = count - visibleSources;
  const label = searching ? `搜索结果 · ${count} 个网站` : '读取网页';
  const Icon = searching ? Search : BookOpen;
  const detail = [
    actor,
    searching && activity.queryCount
      ? `${activity.queryCount} 组查询`
      : null,
  ]
    .filter(Boolean)
    .join(' · ');
  const canExpand = searching ? hidden > 0 : count > 0;
  const sources = (
    searching && !open ? activity.sources.slice(0, visibleSources) : activity.sources
  ).map((source) => (
    <a
      key={source.host + source.url}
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
      {canExpand ? (
        <button
          className="process-line"
          type="button"
          onClick={toggle}
          aria-expanded={open}
          aria-controls={id}
        >
          {summary}
        </button>
      ) : (
        <div className="process-line">{summary}</div>
      )}

      {searching && count > 0 && (
        <div id={id} className="process-source-list">
          {sources}
          {hidden > 0 && (
            <button
              className="process-source process-source-more"
              type="button"
              aria-expanded={open}
              aria-controls={id}
              onClick={toggle}
            >
              {open ? '收起网站' : `还有 ${hidden} 个`}
            </button>
          )}
        </div>
      )}

      {!searching && count > 0 && (
        <div
          id={id}
          className="process-fold"
          data-open={open}
          aria-hidden={!open}
        >
          <div>
            <div className="process-source-list">{sources}</div>
          </div>
        </div>
      )}
    </div>
  );
}

function operationIcon(call: PreservedToolCall) {
  const kind = call.trace?.kind;
  if (kind === 'website') return Globe;
  if (kind === 'command') return TerminalSquare;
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

const TOOL_ZH_NAMES: Record<string, string> = {
  direct_read: '读取项目文件',
  direct_search: '搜索项目文件',
  direct_edit: '编辑文件',
  direct_list: '列出项目文件',
  workspace_terminal: '运行终端命令',
  connector_tool_call: '调用连接工具',
  'opencode/websearch': '搜索网页',
  'opencode/webfetch': '读取网页',
  agent_spawn: '分派子任务',
};

function toolActionTitle(call: PreservedToolCall) {
  const kind = call.trace?.kind;
  if (kind === 'website') return '打开';
  if (kind === 'command') return '运行';
  if (kind === 'read') return '读取';
  if (kind === 'search') return '搜索';
  if (kind === 'edit') return '编辑';
  return TOOL_ZH_NAMES[call.name] ?? '调用工具';
}

function ToolStep({
  call,
  open,
  toggle,
}: {
  call: PreservedToolCall;
  open: boolean;
  toggle: () => void;
}) {
  const id = useId();
  const working = call.state === 'running';
  const [visited, setVisited] = useState(false);
  const sites = call.trace?.sites;
  const action = toolActionTitle(call);
  const target = sites?.join('、') || call.trace?.label || call.target || '';
  const label = [action, target].filter(Boolean).join(' ');
  const Icon = operationIcon(call);

  const details: [string, string][] = [['工具', call.name]];
  if (call.trace?.label) {
    details.push([
      call.trace.kind === 'command' ? '命令' : '目标',
      call.trace.label,
    ]);
  }
  if (call.workerName) details.push(['执行者', call.workerName]);
  if (sites?.length) details.push(['站点', sites.join('\n')]);

  return (
    <>
      <button
        className="ah-rv-row process-line"
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          if (!open) setVisited(true);
          toggle();
        }}
        title={label}
      >
        {sites?.length ? (
          <SiteMarks sites={sites} />
        ) : (
          <Icon size={15} aria-hidden="true" />
        )}
        <span className={'process-label' + (working ? ' process-sheen' : '')}>
          {label}
        </span>
      </button>
      <div
        id={id}
        className="process-fold"
        data-open={open}
        aria-hidden={!open}
      >
        <div>
          {(visited || open) && (
            <div className="process-detail">
              <dl>
                {details.map(([name, value]) => (
                  <div key={name}>
                    <dt>{name}</dt>
                    <dd>{value}</dd>
                    <CopyButton value={value} label={`复制${name}`} />
                  </div>
                ))}
              </dl>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * Preserved ThinkingActivityCard from agent-hub (codex/harness-tools-dev):
 * Exact DOM, typography, fold transition, sheen animation, ToolStep, and WebActivityStep.
 */
export function ThinkingActivityCard({
  entries,
  running = false,
  elapsedSeconds = 5,
}: {
  entries: PreservedProcessEntry[];
  running?: boolean;
  elapsedSeconds?: number;
}) {
  // Mirrors agent-hub: expanded while the run is live, collapsed once it ends,
  // unless the reader has made an explicit choice for the current state.
  const [choice, setChoice] = useState<{ running: boolean; open: boolean }>();
  const [openStepKey, setOpenStepKey] = useState<string | undefined>(undefined);
  const [visited, setVisited] = useState(false);
  const id = useId();

  const expanded = choice?.running === running ? choice.open : running;

  useEffect(() => {
    if (expanded) setVisited(true);
  }, [expanded]);

  if (!entries.length) {
    return running ? (
      <div className="turn-process">
        <span className="process-sheen">正在思考</span>
      </div>
    ) : null;
  }

  const elapsed =
    elapsedSeconds >= 60
      ? `${Math.floor(elapsedSeconds / 60)} 分 ${elapsedSeconds % 60} 秒`
      : `${elapsedSeconds} 秒`;
  const title = running ? '执行过程' : `用时 ${elapsed}`;

  return (
    <section className="turn-process ah-thinking-compact">
      <button
        type="button"
        className="process-heading ah-thinking-head"
        aria-expanded={expanded}
        aria-controls={id}
        onClick={() => setChoice({ running, open: !expanded })}
      >
        <span className={running ? 'process-sheen' : undefined}>{title}</span>
        <ChevronRight
          size={13}
          className="process-chevron"
          aria-hidden="true"
        />
      </button>

      <div
        id={id}
        className="process-fold process-overview"
        data-open={expanded}
        aria-hidden={!expanded}
      >
        <div>
          {(expanded || visited) && (
            <ol className="process-list">
              {entries.map((entry) => {
                const isOpen = openStepKey === entry.key;
                const toggle = () =>
                  setOpenStepKey((curr) =>
                    curr === entry.key ? undefined : entry.key
                  );

                if (entry.kind === 'tool') {
                  const web = entry.call.trace?.webActivity;
                  return (
                    <li
                      key={entry.key}
                      data-arrival="true"
                      className="ah-rv-row-wrap"
                    >
                      {web ? (
                        <WebActivityStep
                          activity={web}
                          actor={entry.actorLabel}
                          open={isOpen}
                          toggle={toggle}
                        />
                      ) : (
                        <ToolStep
                          call={entry.call}
                          open={isOpen}
                          toggle={toggle}
                        />
                      )}
                    </li>
                  );
                }

                if (entry.kind === 'agents') {
                  return (
                    <li key={entry.key} data-arrival="true">
                      <AgentCreation agents={entry.agents} />
                    </li>
                  );
                }

                return (
                  <li
                    key={entry.key}
                    data-arrival="true"
                    className="process-commentary"
                  >
                    {entry.text}
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      </div>
    </section>
  );
}
