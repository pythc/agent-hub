import { useOpenDiff } from '../live/diff-navigation';
import { useUiText } from '../live/interfaceText';
import type { CheckpointTarget } from '../live/contracts';
import type { ForkFromCheckpoint } from '../live/checkpoint-history';
import { AsyncPanel } from './AsyncPanel';
import { RoppoFileDiffView, type InsertReference } from './FileChanges';
import { agentDisplayName } from '../data/bots';
import { timelineAssistants, timelineCalls } from '../live/projection';
import { useWorkspaceData } from '../live/WorkspaceData';
import { RoppoSelect } from './ui/RoppoPrimitives';
import { snapshotDiffs, useFileIndex } from '../live/workbench';
import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'framer-motion';
import {
  ChartGantt,
  ChevronRight,
  CircleGauge,
  FileCode2,
  FolderOpen,
  GitCommitHorizontal,
  GitCompareArrows,
  GitFork,
  Globe,
  MonitorSmartphone,
  Plus,
  Search,
  TerminalSquare,
  Workflow,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  ContextUsageSnapshot,
  FileDiffSummary,
} from '../data/harness';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';
import { RIGHT_PANEL_MIN_WIDTH as MIN_WIDTH } from '../workspace-layout';
import { InspectorTabs } from './InspectorTabs';
import { SidebarToggle } from './SidebarToggle';

const workbench = () => import('./RightWorkbenchTools');
const RoppoFileManagerView = React.lazy(() => workbench().then(m => ({ default: m.RoppoFileManagerView })));
const RoppoTerminalView = React.lazy(() => workbench().then(m => ({ default: m.RoppoTerminalView })));
const RoppoBrowserView = React.lazy(() => workbench().then(m => ({ default: m.RoppoBrowserView })));
const RoppoCheckpointsView = React.lazy(() => import('./CheckpointRail').then(m => ({ default: m.RoppoCheckpointsView })));
const RoppoContextUsageView = React.lazy(() => import('./ContextUsageView').then(m => ({ default: m.RoppoContextUsageView })));
const RoppoCommitTrailView = React.lazy(() => import('./CommitTrail').then(m => ({ default: m.RoppoCommitTrailView })));
const RoppoCollabTimelineView = React.lazy(() => import('./preserved/AgentBranches').then(m => ({ default: m.AgentBranches })));

export type InspectorTabId =
  | 'home'
  | 'files'
  | 'terminal'
  | 'diff'
  | 'browser'
  | 'checkpoints'
  | 'context'
  | 'commits'
  | 'workflowLibrary'
  | 'workflow'
  | 'branches'
  | 'station';

interface RightInspectorProps {
  station?: React.ReactNode;
  workflowLibrary: React.ReactNode;
  workflowCanvas: React.ReactNode;
  open: boolean;
  width: number;
  onWidthChange: (w: number) => void;
  onResetWidth: () => void;
  maximized: boolean;
  onToggleMaximize?: () => void;
  reserveLeftToggle?: boolean;
  tabs: InspectorTabId[];
  activeTab: InspectorTabId;
  onSelectTab: (tab: InspectorTabId) => void;
  onInteract: () => void;
  onOpenTab: (tab: InspectorTabId) => void;
  onCloseTab: (tab: InspectorTabId) => void;
  onToggleOpen: () => void;
  usage: ContextUsageSnapshot;
  onCompactContext: () => void;
  checkpointTarget?: CheckpointTarget;
  onForkFromCheckpoint: ForkFromCheckpoint;
  onSelectAssistant: (id: string, point?: string) => void;
  diffs?: FileDiffSummary[];
  onInsertReference: InsertReference;
}

const TAB_META: Record<InspectorTabId, { label: string; Icon: LucideIcon }> = {
  home: { label: '新标签页', Icon: Plus },
  files: { label: '文件管理器', Icon: FolderOpen },
  terminal: { label: '终端', Icon: TerminalSquare },
  diff: { label: '文件改动', Icon: GitCompareArrows },
  browser: { label: '内置浏览器', Icon: Globe },
  checkpoints: { label: '检查点', Icon: GitFork },
  context: { label: '上下文用量', Icon: CircleGauge },
  commits: { label: '提交轨迹', Icon: GitCommitHorizontal },
  branches: { label: '协作时间线', Icon: ChartGantt },
  workflowLibrary: { label: '工作流列表', Icon: Workflow },
  workflow: { label: '工作流画布', Icon: Workflow },
  station: { label: '远程 Roppo', Icon: MonitorSmartphone },
};

const LAUNCHER_TILES: InspectorTabId[] = [
  'files',
  'terminal',
  'diff',
  'browser',
  'checkpoints',
  'context',
  'commits',
  'workflow',
  'branches',
  'station',
];

const MAX_WIDTH = 680;
const SEARCH_HINTS: Record<string, string> = {
  files: 'files workspace folder 目录',
  diff: 'diff changes patch 修改 差异 比较 版本',
  terminal: 'terminal shell 命令',
  browser: 'browser web 网页',
  checkpoints: 'checkpoints restore fork 恢复 分支 快照',
  context: 'context usage tokens performance 性能 耗时',
  commits: 'commits git 交付',
  branches: 'timeline calls tools trace 调用 工具 执行',
  workflow: 'workflows automation 自动化',
  station: 'remote devices peers pairing 连接 远程 设备 配对',
};

export const RightInspector: React.FC<RightInspectorProps> = ({
  workflowLibrary,
  workflowCanvas,
  station,
  open,
  width,
  onWidthChange,
  onResetWidth,
  maximized,
  onToggleMaximize,
  reserveLeftToggle,
  tabs,
  activeTab,
  onSelectTab,
  onInteract,
  onOpenTab,
  onCloseTab,
  onToggleOpen,
  usage,
  onCompactContext,
  checkpointTarget,
  onForkFromCheckpoint,
  onSelectAssistant,
  diffs: suppliedDiffs,
  onInsertReference,
}) => {
  const t = useUiText();
  const openDiff = useOpenDiff();
  const [launcherQuery, setLauncherQuery] = useState('');
  const live = useWorkspaceData();
  const round = live?.timelineRound;
  const liveAssistants = useMemo(() => timelineAssistants(round?.assistants ?? [], live?.timeline?.windows),
    [round?.assistants, live?.timeline]);
  const liveCalls = useMemo(() => timelineCalls(round?.calls), [round?.calls]);
  const leadWindow = live?.timeline?.windows.find(reading => reading.role === 'direct');
  const diffs = useMemo(() => suppliedDiffs ?? (live?.current && live.current.conversation.id === live.selected
    ? snapshotDiffs(live.current) : []), [suppliedDiffs, live?.current, live?.selected]);
  const [initialFile, setInitialFile] = useState<{ conversation?: string; path: string }>();
  useEffect(() => { setInitialFile(undefined); setLauncherQuery(''); }, [live?.selected]);
  const index = useFileIndex(live?.selected, open && activeTab === 'home' && !!launcherQuery.trim());
  const files = index.files;
  const [resizing, setResizing] = useState(false);
  const [handleHover, setHandleHover] = useState(false);
  const dragStartRef = useRef<{ x: number; startW: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const panel = useRef<HTMLElement>(null);
  useLayoutEffect(() => { if (panel.current) panel.current.inert = !open; }, [open]);
  const tabGroup = useId();
  const reduced = useReducedMotionConfig();

  const query = launcherQuery.trim().toLowerCase();
  const tools = query ? LAUNCHER_TILES.filter(id => {
    const label = TAB_META[id].label;
    return [label, t(label), id, SEARCH_HINTS[id]].join(' ').toLowerCase().includes(query);
  }) : [];
  const launch = (id: InspectorTabId) => {
    setLauncherQuery('');
    if (id === 'diff') { openDiff(); return; }
    onOpenTab(id === 'workflow' ? 'workflowLibrary' : id);
  };
  const selectFile = (path: string) => {
    setInitialFile({ conversation: live?.selected, path });
    launch('files');
  };

  const filteredFiles = useMemo(() => {
    const q = launcherQuery.trim().toLowerCase();
    if (!q) return [];
    return files.filter((f) => f.path.toLowerCase().includes(q));
  }, [files, launcherQuery]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (maximized) return;
    e.preventDefault();
    const handle = e.currentTarget;
    dragStartRef.current = { x: e.clientX, startW: width };
    setResizing(true);
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const next = Math.min(
        Math.max(MAX_WIDTH, dragStartRef.current.startW),
        Math.max(
          MIN_WIDTH,
          dragStartRef.current.startW + (dragStartRef.current.x - ev.clientX)
        )
      );
      onWidthChange(next);
    };
    const onEnd = () => {
      dragStartRef.current = null;
      setResizing(false);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', onEnd);
      handle.removeEventListener('pointercancel', onEnd);
      if (handle.hasPointerCapture(e.pointerId)) {
        handle.releasePointerCapture(e.pointerId);
      }
      dragCleanupRef.current = null;
    };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', onEnd);
    handle.addEventListener('pointercancel', onEnd);
    dragCleanupRef.current = onEnd;
  };

  useEffect(() => {
    if (!open) dragCleanupRef.current?.();
  }, [open]);

  useEffect(
    () => () => {
      dragCleanupRef.current?.();
    },
    []
  );

  const isWide = maximized || width >= 500;

  return (
    <>
      <SidebarToggle side="right" open={open} onToggle={() => { onInteract(); onToggleOpen(); }} />
      <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="roppo-right-workbench"
          ref={panel}
          id="workspace-right-inspector"
          onPointerDownCapture={onInteract}
          onFocusCapture={onInteract}
          initial={maximized || reduced ? { opacity: 0 } : { width: 0, opacity: 0 }}
          animate={
            maximized
              ? { width: '100%', opacity: 1 }
              : { width, opacity: 1 }
          }
          exit={maximized || reduced ? { opacity: 0 } : { width: 0, opacity: 0 }}
          transition={
            resizing || reduced
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 36, mass: 0.85 }
          }
          style={{
            flex: maximized ? 1 : '0 0 auto',
            minWidth: 0,
            height: '100%',
            background: 'var(--bg-canvas)',
            borderLeft: maximized ? 'none' : '1px solid var(--border-hairline)',
            position: 'relative',
            zIndex: 25,
            display: 'flex',
            flexDirection: 'column',
            overflow: 'visible',
          }}
        >
          {/* Left-Edge Draggable Resize Handle (disabled when maximized) */}
          {!maximized && onToggleMaximize && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={t('拖动调整右侧栏宽度')}
              title={t('拖动调整宽度，双击恢复默认')}
              tabIndex={0} aria-valuemin={MIN_WIDTH} aria-valuemax={Math.max(MAX_WIDTH, width)} aria-valuenow={Math.round(width)}
              onKeyDown={e => {
                if (e.key === 'Enter') onResetWidth();
                else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
                  onWidthChange(Math.min(Math.max(width, MAX_WIDTH), Math.max(MIN_WIDTH, width + (e.key === 'ArrowLeft' ? 20 : -20))));
                else return;
                e.preventDefault();
              }}
              onPointerDown={startResize}
              onDoubleClick={onResetWidth}
              onMouseEnter={() => setHandleHover(true)}
              onMouseLeave={() => setHandleHover(false)}
              style={{
                position: 'absolute',
                top: 0,
                left: -4,
                bottom: 0,
                width: 8,
                cursor: 'col-resize',
                zIndex: 50,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <span
                style={{
                  width: resizing || handleHover ? 3 : 0,
                  height: resizing ? '100%' : 40,
                  borderRadius: 999,
                  background: resizing
                    ? 'rgba(24, 24, 27, 0.35)'
                    : 'rgba(24, 24, 27, 0.16)',
                  transition:
                    'width 120ms ease, height 160ms ease, background 120ms ease',
                }}
              />
            </div>
          )}

          {/* Isolate the tab highlight's shared layout from the sidebar exit. */}
          <AnimatePresence initial={false}>
          <div key="workbench-content"
            style={{
              width: '100%',
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <InspectorTabs prefix={tabGroup} labels={TAB_META} tabs={tabs} selected={activeTab}
              onActivate={onSelectTab} onClose={onCloseTab} onNew={() => onOpenTab('home')}
              maximized={maximized} reserveLeft={reserveLeftToggle} onMaximize={onToggleMaximize} />

            <div role="tabpanel" id={tabGroup + '-panel'} aria-labelledby={tabGroup + '-' + activeTab} tabIndex={0}
              className="clean-scroll"
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: activeTab === 'workflow' || activeTab === 'station' ? 0 : activeTab === 'home' ? '20px 18px 24px' : '14px 16px 24px',
              }}
            >
              {station && <div hidden={activeTab !== 'station'} style={{ height: '100%' }}>{station}</div>}
              {workflowCanvas && <div hidden={activeTab !== 'workflow'} style={{ height: '100%' }}>
                {workflowCanvas}
              </div>}
              {activeTab === 'workflowLibrary' && <div className="workspace-workflows">
                {workflowLibrary}
              </div>}
              {activeTab === 'home' && (
                <div
                  style={{
                    maxWidth: maximized ? 760 : '100%',
                    margin: maximized ? '28px auto 0' : 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 16,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                      padding: '9px 14px',
                      borderRadius: 999,
                      background: 'var(--workspace-control, #F6F6F8)',
                      border: '1px solid var(--workspace-border, #ECECF0)',
                    }}
                  >
                    <Search size={14} color="var(--workspace-subtle, #8E8E95)" />
                    <input
                      value={launcherQuery}
                      onChange={(e) => setLauncherQuery(e.target.value)}
                      onKeyDown={e => {
                        if (e.nativeEvent.isComposing) return;
                        if (e.key === 'Escape' && launcherQuery) {
                          e.preventDefault();
                          setLauncherQuery('');
                        }
                        if (e.key !== 'Enter' || !query || e.repeat) return;
                        if (tools.length) launch(tools[0]);
                        else if (filteredFiles.length) selectFile(filteredFiles[0].path);
                      }}
                      placeholder={t('搜索工具或工作区文件')} aria-label={t('搜索工具或工作区文件')}
                      style={{ flex: 1, minWidth: 0, fontSize: 12.5, color: 'var(--workspace-control-ink, #18181B)' }}
                    />
                    {launcherQuery && (
                      <button
                        type="button"
                        title={t('清除搜索')} onClick={() => setLauncherQuery('')}
                        style={{ color: 'var(--workspace-subtle, #8E8E95)', display: 'inline-flex' }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>

                  {launcherQuery.trim() ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {tools.map(id => {
                        const { label, Icon } = TAB_META[id];
                        return <button type="button" key={id} className="inspector-match" onClick={() => launch(id)}>
                          <Icon size={15} aria-hidden /><span>{t(label)}</span><ChevronRight size={13} aria-hidden />
                        </button>;
                      })}
                      {filteredFiles.length > 0 ? (
                        filteredFiles.map((f) => (
                          <button
                            key={f.path}
                            type="button"
                            onClick={() => selectFile(f.path)}
                            style={{
                              padding: '9px 12px',
                              borderRadius: 13,
                              background: 'var(--workspace-control, #FFFFFF)',
                              border: '1px solid var(--workspace-border, #EFEFF2)',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              fontSize: 12.2,
                              color: 'var(--workspace-control-ink, #18181B)',
                            }}
                          >
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, textAlign: 'left', overflowWrap: 'anywhere' }}>
                              <FileCode2 size={14} color="var(--workspace-subtle, #52525B)" />
                              {f.path}
                            </span>
                            <ChevronRight size={13} color="var(--workspace-subtle, #A1A1AA)" />
                          </button>
                        ))
                      ) : tools.length && !index.problem ? null : (
                        <div role="status" style={{ padding: 20, textAlign: 'center', fontSize: 12, color: 'var(--workspace-subtle, #8E8E95)' }}>
                          {index.problem || (index.loading ? t('正在加载…') : t('未找到匹配的工具或文件'))}
                        </div>
                      )}
                    </div>
                  ) : (
                    <>
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: maximized
                            ? 'repeat(3, minmax(0, 1fr))'
                            : 'repeat(' + (width < 326 ? 2 : 3) + ', minmax(0, 1fr))',
                          gap: 10,
                        }}
                      >
                        {LAUNCHER_TILES.map((tileId) => {
                          const { label, Icon } = TAB_META[tileId];
                          return (
                            <motion.button
                              key={tileId}
                              type="button"
                              whileHover={{
                                y: reduced ? 0 : -1.5,
                                borderColor: 'var(--workspace-border-strong, #DCDCE4)',
                                boxShadow: '0 6px 18px rgba(0, 0, 0, 0.045)',
                              }}
                              whileTap={reduced ? undefined : { scale: 0.965 }}
                              transition={ROPPO_SPRING_SNAPPY}
                              onClick={() => launch(tileId)}
                              style={{
                                padding: '13px 11px 12px', overflowWrap: 'anywhere', minWidth: 0,
                                borderRadius: 16,
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #EFEFF2)',
                                display: 'flex',
                                flexDirection: 'column',
                                alignItems: 'flex-start',
                                gap: 10,
                                textAlign: 'left',
                                ...(tileId === 'station' && {
                                  gridColumn: '1 / -1', flexDirection: 'row', alignItems: 'center', paddingBlock: 9,
                                }),
                              }}
                            >
                              <span
                                style={{
                                  width: 30,
                                  height: 30,
                                  borderRadius: 999,
                                  background: 'var(--workspace-control-hover, #F4F4F6)',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: 'var(--workspace-control-ink, #18181B)',
                                }}
                              >
                                <Icon size={15} strokeWidth={1.85} />
                              </span>
                              <span style={{ fontSize: 12.2, fontWeight: 550, color: 'var(--workspace-control-ink, #1C1C20)' }}>
                                {t(label)}
                              </span>
                              {tileId === 'station' && <ChevronRight size={15} style={{ marginLeft: 'auto', color: 'var(--text-secondary)' }} />}
                            </motion.button>
                          );
                        })}
                      </div>

                      <div>
                        <div style={{ fontSize: 11.4, color: 'var(--workspace-subtle, #8E8E95)', marginBottom: 8, paddingLeft: 2 }}>
                          {t('最近改动')}
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {diffs.map((d) => (
                            <motion.button
                              key={d.patchId ?? d.file}
                              type="button"
                              whileHover={{ y: -0.5, borderColor: 'var(--workspace-border, #E0E0E8)' }}
                              whileTap={{ scale: 0.99 }}
                              onClick={() => openDiff(d.patchId ? { patchId: d.patchId } : { path: d.file })}
                              style={{
                                padding: '9px 11px',
                                borderRadius: 13,
                                background: 'var(--workspace-control, #FFFFFF)',
                                border: '1px solid var(--workspace-border, #EFEFF2)',
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                fontSize: 12,
                                color: 'var(--workspace-control-ink, #27272A)',
                              }}
                            >
                              <FileCode2 size={14} color="var(--workspace-subtle, #71717A)" />
                              <span style={{ flex: 1, textAlign: 'left', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {d.file}
                              </span>
                              <span style={{ fontSize: 11, color: 'var(--workspace-success, #059669)' }}>+{d.added}</span>
                              <span style={{ fontSize: 11, color: 'var(--workspace-danger, #DC2626)' }}>-{d.removed}</span>
                              <ChevronRight size={13} color="var(--workspace-subtle, #A1A1AA)" />
                            </motion.button>
                          ))}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}

              <AsyncPanel key={activeTab}>
                {activeTab === 'files' && (
                  <RoppoFileManagerView
                    key={live?.selected}
                    wide={isWide}
                    initialFile={initialFile?.conversation === live?.selected ? initialFile?.path : undefined}
                    onInsertReference={onInsertReference}
                  />
                )}
                {activeTab === 'terminal' && (
                  <RoppoTerminalView key={live?.selected} onInsertReference={onInsertReference} />
                )}
                {activeTab === 'diff' && (
                  <RoppoFileDiffView
                    diffs={diffs}
                    onInsertReference={onInsertReference}
                  />
                )}
                {activeTab === 'browser' && (
                  <RoppoBrowserView key={live?.selected} onInsertReference={onInsertReference} />
                )}
                {activeTab === 'checkpoints' && (
                  <RoppoCheckpointsView
                    key={live?.selected + ':' + (checkpointTarget?.point ?? '')}
                    target={checkpointTarget}
                    onForkFromCheckpoint={onForkFromCheckpoint}
                    onSelectAssistant={onSelectAssistant}
                  />
                )}
                {activeTab === 'context' && (
                  <RoppoContextUsageView
                    usage={usage}
                    onCompactContext={onCompactContext}
                  />
                )}
                {activeTab === 'commits' && <RoppoCommitTrailView key={live?.selected} />}
                {activeTab === 'branches' && live && round && round.choices.length > 1 && (
                  <div className="rp-timeline-picker">
                    <RoppoSelect ariaLabel={t('时间线回合')} value={round.id}
                      onChange={id => live.chooseTimeline(id === round.autoId ? undefined : id)}
                      options={round.choices.map(item => ({
                        value: item.id,
                        label: new Date(item.createdAt).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', hour12:false}) +
                          ' · ' + (item.title || t('协作时间线')),
                        hint: [item.background && t('后台运行中'), item.assistants.length
                          ? item.assistants.length + ' ' + t('位子助理') : t('仅主助理')].filter(Boolean).join(' · '),
                      }))} />
                  </div>
                )}
                {activeTab === 'branches' && <RoppoCollabTimelineView
                  key={(live?.selected ?? 'demo') + ':' + (round?.id ?? '')}
                  {...(live ? {
                    conversationId: live.selected,
                    assistants: liveAssistants,
                    rootName: live.current?.conversation.agentName ?? agentDisplayName,
                    calls: liveCalls,
                    start: round?.start ?? 0,
                    end: round?.end,
                    running: round?.running,
                    leadRunning: round?.leadRunning,
                    totals: live.timeline,
                    primaryUsage: {
                      inputTokens: leadWindow?.inputTokens ?? undefined,
                      cachedInputTokens: leadWindow?.cachedInputTokens ?? undefined,
                      capacity: leadWindow?.capacity ?? undefined,
                    },
                  } : {})}
                />}
              </AsyncPanel>
            </div>
          </div>
          </AnimatePresence>
        </motion.aside>
      )}
      </AnimatePresence>
    </>
  );
};
