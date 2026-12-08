import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Box,
  Check,
  ChevronRight,
  CircleGauge,
  ClipboardList,
  FileText,
  GitBranch,
  GitCommitHorizontal,
  GitCompareArrows,
  Hand,
  Paperclip,
  Plus,
  Quote,
  RotateCcw,
  Search,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  UsersRound,
  Square,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  ApprovalMode,
  AttachedFileItem,
  CHAT_SKILLS,
  ChatSkillItem,
  ContextUsageSnapshot,
  EFFORT_LABELS,
  findModelSpec,
  formatEffortLabel,
  MODEL_CONNECTIONS,
  type ModelConnection,
  QuotedMessageRef,
  ReasoningEffort,
  SendShortcutMode,
} from '../data/harness';
import { useWorkspaceData } from '../live/WorkspaceData';
import { GROK_SPRING_SNAPPY } from './ui/GrokPrimitives';

export type SlashCommandId =
  | 'model'
  | 'attach'
  | 'team-template'
  | 'permissions'
  | 'context'
  | 'commits'
  | 'checkpoints'
  | 'diff'
  | 'ref'
  | 'plan';

type PalettePage =
  | 'commands'
  | 'model'
  | 'model-list'
  | 'permissions'
  | 'context'
  | 'ref';

const SLASH_COMMANDS: Array<{
  id: SlashCommandId;
  title: string;
  hasChevron?: boolean;
  Icon: LucideIcon;
}> = [
  { id: 'model', title: '模型连接', Icon: SlidersHorizontal, hasChevron: true },
  { id: 'attach', title: '添加文件', Icon: Paperclip },
  { id: 'team-template', title: '加载团队模板', Icon: UsersRound },
  { id: 'permissions', title: '审批策略', Icon: ShieldCheck, hasChevron: true },
  { id: 'context', title: '上下文用量', Icon: CircleGauge, hasChevron: true },
  { id: 'commits', title: '提交轨迹', Icon: GitCommitHorizontal },
  { id: 'checkpoints', title: '检查点', Icon: GitBranch },
  { id: 'diff', title: '文件改动', Icon: GitCompareArrows },
  { id: 'ref', title: '引用消息', Icon: Quote, hasChevron: true },
  { id: 'plan', title: '先规划再执行', Icon: ClipboardList },
];

const emptyConnection: ModelConnection = { id: '', label: '', defaultModel: '', models: [] };

export interface UsageRingProps {
  fraction: number | null;
  size?: number;
}

export const UsageRing: React.FC<UsageRingProps> = ({ fraction, size = 18 }) => {
  const clamped = fraction === null ? null : Math.min(1, Math.max(0, fraction));
  const strokeColor =
    clamped === null
      ? '#A1A1AA'
      : clamped >= 0.88
        ? '#DC2626'
        : clamped >= 0.72
          ? '#D97706'
          : '#18181B';
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0 }}
    >
      <circle
        cx="12"
        cy="12"
        r="8.5"
        fill="none"
        stroke={clamped === null ? '#B4B4BC' : '#E4E4EA'}
        strokeWidth="2.1"
        strokeDasharray={clamped === null ? '2.2 3' : undefined}
      />
      {clamped !== null && clamped > 0 && (
        <circle
          cx="12"
          cy="12"
          r="8.5"
          fill="none"
          stroke={strokeColor}
          strokeWidth="2.2"
          strokeLinecap="round"
          pathLength={100}
          strokeDasharray="100"
          strokeDashoffset={100 - clamped * 100}
          transform="rotate(-90 12 12)"
          style={{
            transition: 'stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1)',
          }}
        />
      )}
    </svg>
  );
};

interface HarnessComposerProps {
  placeholder?: string;
  draft: string;
  onDraftChange: (value: string) => void;
  isStreaming: boolean;
  onStopStreaming: () => void;
  onListeningChange: (listening: boolean) => void;
  // Model & Effort
  backendId: string;
  modelId: string;
  effort: ReasoningEffort | null;
  onChangeModel: (
    backendId: string,
    modelId: string,
    effort: ReasoningEffort | null
  ) => void;
  // Approval Policy
  approvalMode: ApprovalMode;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
  // Usage
  usage: ContextUsageSnapshot;
  onOpenContextDetails: () => void;
  // Workbench direct commands
  onOpenCommits: () => void;
  onOpenCheckpoints: () => void;
  onOpenDiff: () => void;
  // Mounted draft modifiers
  activeSkill: ChatSkillItem | null;
  onChangeSkill: (skill: ChatSkillItem | null) => void;
  planMode: boolean;
  onChangePlanMode: (enabled: boolean) => void;
  onChooseTeamTemplate: () => void;
  quotedMessage: QuotedMessageRef | null;
  onChangeQuotedMessage: (ref: QuotedMessageRef | null) => void;
  attachments: AttachedFileItem[];
  onAddAttachments: (files: AttachedFileItem[]) => void;
  onRemoveAttachment: (id: string) => void;
  // Message candidates for /ref
  referenceCandidates: QuotedMessageRef[];
  sendShortcut: SendShortcutMode;
  onSend: (payload: {
    text: string;
    skill: ChatSkillItem | null;
    planMode: boolean;
    quote: QuotedMessageRef | null;
    attachments: AttachedFileItem[];
  }) => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const HarnessComposer: React.FC<HarnessComposerProps> = ({
  placeholder = '输入消息...（敲 / 打开命令与技能菜单）',
  draft,
  onDraftChange,
  isStreaming,
  onStopStreaming,
  onListeningChange,
  backendId,
  modelId,
  effort,
  onChangeModel,
  approvalMode,
  onChangeApprovalMode,
  usage,
  onOpenContextDetails,
  onOpenCommits,
  onOpenCheckpoints,
  onOpenDiff,
  activeSkill,
  onChangeSkill,
  planMode,
  onChangePlanMode,
  onChooseTeamTemplate,
  quotedMessage,
  onChangeQuotedMessage,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  referenceCandidates,
  sendShortcut,
  onSend,
}) => {
  const [focused, setFocused] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSource, setPaletteSource] = useState<
    'slash' | 'plus' | 'model' | 'permissions' | 'context'
  >('plus');
  const [page, setPage] = useState<PalettePage>('commands');
  const [activeIndex, setActiveIndex] = useState(0);

  // Model picker sub-state
  const [browsingBackend, setBrowsingBackend] = useState(backendId);
  const live = useWorkspaceData();
  const teamDraft = live?.teamDraft;
  const teamName = teamDraft?.name ?? live?.selectedRow?.team?.name;
  const loadingTeam = !!live?.readingTeam;
  const skills = live?.skills ?? CHAT_SKILLS;
  const connections = live?.modelCatalog ?? MODEL_CONNECTIONS;
  const loadCapabilities = live?.loadCapabilities;
  const report = live?.report;
  useEffect(() => {
    if (!paletteOpen || !loadCapabilities || (page !== 'model' && page !== 'model-list')) return;
    const id = page === 'model' ? backendId : browsingBackend;
    void loadCapabilities(id).catch(error => report?.(error.message));
  }, [backendId, browsingBackend, loadCapabilities, page, paletteOpen, report]);
  const [modelQuery, setModelQuery] = useState('');
  // Reference picker sub-state
  const [refQuery, setRefQuery] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Slash query the user explicitly dismissed, so the auto-open effect below
  // does not immediately reopen the palette they just closed
  const slashDismissedRef = useRef<string | null>(null);

  const slashQuery = useMemo(() => {
    if (!draft.startsWith('/')) return null;
    const after = draft.slice(1);
    if (/\s/.test(after)) return null;
    return after.toLowerCase();
  }, [draft]);

  // Open/close slash palette automatically when typing `/` at position 0
  useEffect(() => {
    if (slashQuery === null) {
      slashDismissedRef.current = null;
      if (paletteSource === 'slash') setPaletteOpen(false);
      return;
    }
    if (slashDismissedRef.current === slashQuery) return;
    setPaletteOpen(true);
    setPaletteSource('slash');
    setPage('commands');
    setActiveIndex(0);
  }, [slashQuery, paletteSource]);

  // Escape closes the palette wherever focus currently sits
  useEffect(() => {
    if (!paletteOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      setPaletteOpen(false);
      slashDismissedRef.current = slashQuery;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteOpen, slashQuery]);

  // Click outside to close palette
  useEffect(() => {
    if (!paletteOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        containerRef.current &&
        !containerRef.current.contains(e.target)
      ) {
        setPaletteOpen(false);
        slashDismissedRef.current = slashQuery;
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [paletteOpen, slashQuery]);

  // Auto-resize textarea
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    if (!draft) {
      el.style.height = '24px';
      return;
    }
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 136)}px`;
  }, [draft]);

  // Matching slash commands & skills
  const query = paletteSource === 'slash' ? (slashQuery ?? '') : '';
  const filteredCommands = useMemo(
    () =>
      SLASH_COMMANDS.map(c => c.id === 'team-template' && teamDraft ? { ...c, title: '更换团队模板' } : c)
        .filter(c => !query || c.id.startsWith(query) || c.title.toLowerCase().includes(query)),
    [query, teamDraft]
  );
  const filteredSkills = useMemo(
    () =>
      skills.filter(
        (s) =>
          !query ||
          s.name.toLowerCase().includes(query) ||
          s.description.toLowerCase().includes(query)
      ),
    [query, skills]
  );

  const totalSlashItems = filteredCommands.length + filteredSkills.length;

  // Usage metrics for UsageRing & ContextOverview
  const knownFraction = usage.inputTokens != null && usage.capacity > 0 ? usage.inputTokens / usage.capacity : null;
  const usageFraction = knownFraction ?? (usage.inputTokens != null ? 1 : null);
  const usagePercentLabel = knownFraction != null
    ? `已用 ${(knownFraction * 100).toFixed(1)}%`
    : usage.inputTokens == null ? '暂无用量记录' : '';
  const usageTokensLabel =
    usage.inputTokens != null
      ? [usage.inputTokens, ...(usage.capacity > 0 ? [usage.capacity] : [])].map(value => value.toLocaleString('zh-CN')).join(' / ') + ' tokens'
      : usage.capacity > 0 ? '窗口上限 ' + usage.capacity.toLocaleString('zh-CN') + ' tokens' : '';
  const cacheRate =
    usage.cachedInputTokens != null &&
    usage.inputTokens &&
    usage.inputTokens > 0
      ? `${((usage.cachedInputTokens / usage.inputTokens) * 100).toFixed(1)}%`
      : null;

  const connection = connections.find(item => item.id === backendId);
  const currentModelSpec = live ? connection?.models.find(item => item.id === modelId) : findModelSpec(backendId, modelId).spec;
  const effortStops: Array<ReasoningEffort | null> = [null, ...(currentModelSpec?.efforts ?? [])];
  const currentEffortIdx = Math.max(0, effortStops.indexOf(effort));

  const browsingConn = connections.find(item => item.id === browsingBackend) ?? connections[0] ?? emptyConnection;
  const filteredModels = useMemo(() => {
    const q = modelQuery.trim().toLowerCase();
    return browsingConn.models.filter(
      (m) => !q || m.id.toLowerCase().includes(q)
    );
  }, [browsingConn, modelQuery]);

  const filteredRefs = useMemo(() => {
    const q = refQuery.trim().toLowerCase();
    return referenceCandidates.filter(
      (r) =>
        !q ||
        r.text.toLowerCase().includes(q) ||
        r.speaker.toLowerCase().includes(q)
    );
  }, [referenceCandidates, refQuery]);

  const clearSlashDraft = () => {
    if (paletteSource === 'slash' && draft.startsWith('/')) {
      onDraftChange('');
    }
  };

  const openTrigger = (
    source: 'plus' | 'model' | 'permissions' | 'context'
  ) => {
    const targetPage = source === 'plus' ? 'commands' : source;
    if (paletteOpen && page === targetPage) {
      setPaletteOpen(false);
      return;
    }
    setPaletteSource(source);
    setPage(targetPage);
    setBrowsingBackend(backendId);
    setModelQuery('');
    setRefQuery('');
    setPaletteOpen(true);
  };

  const executeCommand = (cmd: SlashCommandId) => {
    clearSlashDraft();
    // Sub-pages outlive the slash draft, so detach from the slash source first
    const openSubPage = (nextPage: PalettePage) => {
      setPaletteSource('plus');
      setPage(nextPage);
      setPaletteOpen(true);
    };
    switch (cmd) {
      case 'model':
        setBrowsingBackend(backendId);
        openSubPage('model');
        break;
      case 'permissions':
        openSubPage('permissions');
        break;
      case 'context':
        openSubPage('context');
        break;
      case 'ref':
        setRefQuery('');
        openSubPage('ref');
        break;
      case 'attach':
        setPaletteOpen(false);
        fileInputRef.current?.click();
        break;
      case 'team-template':
        setPaletteOpen(false);
        onChooseTeamTemplate();
        break;
      case 'commits':
        setPaletteOpen(false);
        onOpenCommits();
        break;
      case 'checkpoints':
        setPaletteOpen(false);
        onOpenCheckpoints();
        break;
      case 'diff':
        setPaletteOpen(false);
        onOpenDiff();
        break;
      case 'plan':
        setPaletteOpen(false);
        onChangePlanMode(!planMode);
        textareaRef.current?.focus();
        break;
    }
  };

  const executeSkill = (skill: ChatSkillItem) => {
    clearSlashDraft();
    onChangeSkill(skill);
    setPaletteOpen(false);
    textareaRef.current?.focus();
  };

  const canSend =
    !isStreaming && !live?.uploading && !loadingTeam &&
    (draft.trim().length > 0 || attachments.length > 0 || activeSkill !== null);

  const attachFiles = (files: File[]) => onAddAttachments(files.map(file => ({
    id: crypto.randomUUID(), name: file.name, sizeBytes: file.size, file,
  })));

  const submitMessage = () => {
    if (!canSend) return;
    const textToSend =
      draft.trim() ||
      (activeSkill ? activeSkill.promptHint : `已附加 ${attachments.length} 个文件，请帮我分析。`);
    onSend({
      text: textToSend,
      skill: activeSkill,
      planMode,
      quote: quotedMessage,
      attachments,
    });
    onDraftChange('');
    setPaletteOpen(false);
    onListeningChange(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;

    if (paletteOpen && page === 'commands' && totalSlashItems > 0) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % totalSlashItems);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + totalSlashItems) % totalSlashItems);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        if (activeIndex < filteredCommands.length) {
          executeCommand(filteredCommands[activeIndex].id);
        } else {
          const sk = filteredSkills[activeIndex - filteredCommands.length];
          if (sk) executeSkill(sk);
        }
        return;
      }
    }

    if (sendShortcut === 'enter') {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        submitMessage();
      }
    } else {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        submitMessage();
      }
    }
  };

  const isNestedSubpage =
    (paletteSource === 'plus' || paletteSource === 'slash') &&
    page !== 'commands';

  return (
    <div
      ref={containerRef}
      style={{
        position: 'relative',
        width: '100%',
        maxWidth: 740,
        margin: '0 auto',
      }}
    >
      {/* Hidden real file picker for /attach */}
      <input
        ref={fileInputRef}
        type="file"
        aria-label="选择消息附件"
        multiple
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          if (files.length > 0) attachFiles(files);
          e.target.value = '';
        }}
      />

      {/* Floating Command / Model / Approval / Context / Ref Popover Palette */}
      <AnimatePresence>
        {paletteOpen && (
          <motion.div
            key="harness-composer-palette"
            initial={{ opacity: 0, y: 10, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 8, scale: 0.97 }}
            transition={GROK_SPRING_SNAPPY}
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 10px)',
              left: page === 'context' ? 'auto' : 0,
              right: page === 'context' ? 0 : 'auto',
              transformOrigin:
                page === 'context' ? 'bottom right' : 'bottom left',
              width:
                page === 'ref'
                  ? 380
                  : page === 'model' || page === 'model-list'
                    ? 340
                    : page === 'context'
                      ? 300
                      : 316,
              maxWidth: '100%',
              background: 'rgba(255, 255, 255, 0.97)',
              backdropFilter: 'blur(20px)',
              WebkitBackdropFilter: 'blur(20px)',
              border: '1px solid #E4E4EA',
              borderRadius: 18,
              boxShadow:
                '0 18px 46px rgba(0, 0, 0, 0.11), 0 2px 6px rgba(0, 0, 0, 0.04)',
              overflow: 'hidden',
              zIndex: 60,
            }}
          >
            {/* PAGE 1: Commands + Skills list */}
            {page === 'commands' && (
              <div
                className="clean-scroll"
                style={{
                  maxHeight: 360,
                  overflowY: 'auto',
                  padding: 6,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1,
                }}
              >
                {filteredCommands.map((cmd, idx) => {
                  const Icon = cmd.Icon;
                  const active = idx === activeIndex;
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      disabled={cmd.id === 'team-template' && loadingTeam}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => executeCommand(cmd.id)}
                      style={{
                        width: '100%',
                        padding: '8px 10px',
                        borderRadius: 11,
                        background: active ? '#F2F3F6' : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        textAlign: 'left',
                        color: '#18181B',
                        fontSize: 13,
                      }}
                    >
                      <Icon size={15} color="#52525B" />
                      <span style={{ flex: 1, fontWeight: 500 }}>
                        {cmd.title}
                      </span>
                      {paletteSource === 'slash' ? (
                        <span
                          style={{
                            fontSize: 11.5,
                            color: '#8E8E95',
                            fontFamily:
                              'ui-monospace, SFMono-Regular, Menlo, monospace',
                          }}
                        >
                          /{cmd.id}
                        </span>
                      ) : cmd.id === 'permissions' ? (
                        <span
                          style={{
                            fontSize: 11.5,
                            color:
                              approvalMode === 'full' ? '#C93B3B' : '#6E6E77',
                            fontWeight: 500,
                          }}
                        >
                          {approvalMode === 'full' ? '无需审批' : '请求批准'}
                        </span>
                      ) : cmd.id === 'plan' && planMode ? (
                        <Check size={14} color="#18181B" />
                      ) : null}
                      {cmd.hasChevron && (
                        <ChevronRight size={13} color="#A1A1AA" />
                      )}
                    </button>
                  );
                })}

                {filteredSkills.length > 0 && (
                  <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px solid #F0F0F4' }}>
                    <div
                      style={{
                        padding: '2px 10px 4px',
                        fontSize: 11,
                        fontWeight: 600,
                        color: '#9A9AA3',
                      }}
                    >
                      技能
                    </div>
                    {filteredSkills.map((skill, pos) => {
                      const idx = filteredCommands.length + pos;
                      const active = idx === activeIndex;
                      return (
                        <button
                          key={skill.id}
                          type="button"
                          onMouseEnter={() => setActiveIndex(idx)}
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => executeSkill(skill)}
                          style={{
                            width: '100%',
                            padding: '7px 10px',
                            borderRadius: 11,
                            background: active ? '#F2F3F6' : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            textAlign: 'left',
                          }}
                        >
                          <Box size={15} color="#52525B" style={{ flexShrink: 0 }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 12.5,
                                fontWeight: 600,
                                color: '#18181B',
                                fontFamily:
                                  'ui-monospace, SFMono-Regular, Menlo, monospace',
                              }}
                            >
                              /{skill.name}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: '#7A7A84',
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {skill.description}
                            </div>
                          </div>
                          <span
                            style={{
                              fontSize: 10.5,
                              color: '#9A9AA3',
                              flexShrink: 0,
                            }}
                          >
                            {skill.source}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {totalSlashItems === 0 && (
                  <div
                    style={{
                      padding: '16px 12px',
                      textAlign: 'center',
                      fontSize: 12.5,
                      color: '#8E8E95',
                    }}
                  >
                    没有匹配的命令或技能
                  </div>
                )}
              </div>
            )}

            {/* PAGE 2: Model Dial (Effort Slider + Model Entry) */}
            {page === 'model' && (
              <div style={{ padding: 13, display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {isNestedSubpage && (
                      <button
                        type="button"
                        onClick={() => setPage('commands')}
                        style={{
                          width: 24,
                          height: 24,
                          borderRadius: 8,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          color: '#52525B',
                          background: '#F4F4F6',
                        }}
                      >
                        <ArrowLeft size={14} />
                      </button>
                    )}
                    <div>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: '#18181B',
                        }}
                      >
                        思考强度：{formatEffortLabel(effort)}
                      </div>
                      <button
                        type="button"
                        onClick={() => setPage('model-list')}
                        style={{
                          marginTop: 2,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 3,
                          fontSize: 12,
                          color: '#52525B',
                          fontWeight: 500,
                        }}
                      >
                        <span>{modelId}</span>
                        <ChevronRight size={13} />
                      </button>
                    </div>
                  </div>
                  <button
                    type="button"
                    disabled={effort === null}
                    onClick={() => onChangeModel(backendId, modelId, null)}
                    title="恢复模型默认思考强度"
                    style={{
                      width: 28,
                      height: 28,
                      borderRadius: 9,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: effort === null ? '#C8C8D0' : '#52525B',
                      background: effort === null ? 'transparent' : '#F4F4F6',
                    }}
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>

                {/* Effort Slider Track */}
                <div style={{ padding: '4px 2px 2px' }}>
                  <input
                    type="range"
                    min={0}
                    max={effortStops.length - 1}
                    step={1}
                    value={currentEffortIdx}
                    onChange={(e) => {
                      const next = effortStops[Number(e.target.value)] ?? null;
                      onChangeModel(backendId, modelId, next);
                    }}
                    style={{
                      width: '100%',
                      accentColor: '#18181B',
                      cursor: 'pointer',
                    }}
                  />
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginTop: 5,
                      gap: 4,
                    }}
                  >
                    {effortStops.map((stop, idx) => {
                      const isSel = idx === currentEffortIdx;
                      return (
                        <button
                          key={stop ?? 'default'}
                          type="button"
                          onClick={() => onChangeModel(backendId, modelId, stop)}
                          style={{
                            fontSize: 11,
                            fontWeight: isSel ? 600 : 400,
                            color: isSel ? '#18181B' : '#8E8E95',
                            padding: '2px 5px',
                            borderRadius: 6,
                            background: isSel ? '#EFEFF2' : 'transparent',
                          }}
                        >
                          {stop === null ? '默认' : EFFORT_LABELS[stop]}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => setPage('model-list')}
                  style={{
                    width: '100%',
                    padding: '8px 11px',
                    borderRadius: 11,
                    background: '#F7F7F9',
                    border: '1px solid #ECECF0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12.5,
                    color: '#27272A',
                  }}
                >
                  <span>切换模型与服务商连接</span>
                  <ChevronRight size={14} color="#8E8E95" />
                </button>
              </div>
            )}

            {/* PAGE 2B: Choose Model Subpage */}
            {page === 'model-list' && (
              <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 9 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setPage('model')}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#52525B',
                      background: '#F4F4F6',
                    }}
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <strong style={{ fontSize: 13.5, color: '#18181B' }}>
                    选择模型
                  </strong>
                </div>

                <div style={{ display: 'flex', gap: 6 }}>
                  <select
                    value={browsingBackend}
                    onChange={(e) => {
                      setBrowsingBackend(e.target.value);
                      setModelQuery('');
                    }}
                    style={{
                      height: 30,
                      padding: '0 8px',
                      borderRadius: 9,
                      border: '1px solid #E4E4E9',
                      background: '#FFFFFF',
                      fontSize: 12,
                      color: '#18181B',
                    }}
                  >
                    {connections.map((conn) => (
                      <option key={conn.id} value={conn.id}>
                        {conn.label}
                      </option>
                    ))}
                  </select>
                  <div
                    style={{
                      flex: 1,
                      display: 'flex',
                      alignItems: 'center',
                      gap: 5,
                      height: 30,
                      padding: '0 8px',
                      borderRadius: 9,
                      border: '1px solid #E4E4E9',
                      background: '#FFFFFF',
                    }}
                  >
                    <Search size={12.5} color="#9A9AA3" />
                    <input
                      value={modelQuery}
                      onChange={(e) => setModelQuery(e.target.value)}
                      placeholder="搜索或输入模型名..."
                      style={{ flex: 1, fontSize: 12, color: '#18181B' }}
                    />
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                    maxHeight: 220,
                    overflowY: 'auto',
                  }}
                >
                  {filteredModels.map((m) => {
                    const selected =
                      browsingBackend === backendId && m.id === modelId;
                    return (
                      <button
                        key={m.id}
                        type="button"
                        onClick={() => {
                          onChangeModel(browsingConn.id, m.id, null);
                          setPaletteOpen(false);
                        }}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: 10,
                          background: selected ? '#F2F4F8' : 'transparent',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                          textAlign: 'left',
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontSize: 12.5,
                              fontWeight: 600,
                              color: '#18181B',
                              display: 'flex',
                              alignItems: 'center',
                              gap: 6,
                            }}
                          >
                            <span>{m.id}</span>
                            {m.badge && (
                              <span
                                style={{
                                  fontSize: 10,
                                  fontWeight: 500,
                                  padding: '1px 6px',
                                  borderRadius: 999,
                                  background: '#EFEFF3',
                                  color: '#6E6E77',
                                }}
                              >
                                {m.badge}
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: 11, color: '#8E8E95' }}>
                            上下文 {(m.contextWindow / 1000).toFixed(0)}K tokens
                          </div>
                        </div>
                        {selected && <Check size={14} color="#18181B" />}
                      </button>
                    );
                  })}

                  {modelQuery.trim() &&
                    !filteredModels.some((m) => m.id === modelQuery.trim()) && (
                      <button
                        type="button"
                        onClick={() => {
                          onChangeModel(browsingConn.id, modelQuery.trim(), null);
                          setPaletteOpen(false);
                        }}
                        style={{
                          padding: '8px 10px',
                          borderRadius: 10,
                          background: '#F7F7F9',
                          fontSize: 12.5,
                          color: '#18181B',
                          textAlign: 'left',
                          fontWeight: 500,
                        }}
                      >
                        使用自定义模型：{modelQuery.trim()}
                      </button>
                    )}
                </div>
              </div>
            )}

            {/* PAGE 3: Approval Policy (请求批准 / 无需审批) */}
            {page === 'permissions' && (
              <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '2px 4px 4px',
                  }}
                >
                  {isNestedSubpage && (
                    <button
                      type="button"
                      onClick={() => setPage('commands')}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#52525B',
                        background: '#F4F4F6',
                      }}
                    >
                      <ArrowLeft size={14} />
                    </button>
                  )}
                  <strong style={{ fontSize: 13, color: '#18181B' }}>
                    Roppo 应如何请求批准？
                  </strong>
                </div>

                {(
                  [
                    {
                      id: 'ask',
                      label: '请求批准',
                      desc: '敏感操作（写文件、执行命令）前先弹出审批卡片询问你。',
                      Icon: Hand,
                      accent: '#18181B',
                    },
                    {
                      id: 'full',
                      label: '无需审批',
                      desc: '新任务可自主连续执行敏感操作，适合可信本地工作区。',
                      Icon: ShieldOff,
                      accent: '#C93B3B',
                    },
                  ] as const
                ).map(({ id, label, desc, Icon, accent }) => {
                  const checked = approvalMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => {
                        onChangeApprovalMode(id);
                        setPaletteOpen(false);
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 11px',
                        borderRadius: 12,
                        border: checked
                          ? `1px solid ${id === 'full' ? '#F3C5C5' : '#D4D4DD'}`
                          : '1px solid transparent',
                        background: checked
                          ? id === 'full'
                            ? '#FEF2F2'
                            : '#F4F4F7'
                          : 'transparent',
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 10,
                        textAlign: 'left',
                      }}
                    >
                      <Icon
                        size={16}
                        color={accent}
                        style={{ marginTop: 2, flexShrink: 0 }}
                      />
                      <div style={{ flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: accent,
                          }}
                        >
                          {label}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: '#6E6E77',
                            marginTop: 2,
                            lineHeight: 1.45,
                          }}
                        >
                          {desc}
                        </div>
                      </div>
                      {checked && (
                        <Check
                          size={15}
                          color={accent}
                          style={{ marginTop: 2, flexShrink: 0 }}
                        />
                      )}
                    </button>
                  );
                })}
              </div>
            )}

            {/* PAGE 4: Context Usage Overview */}
            {page === 'context' && (
              <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {isNestedSubpage && (
                    <button
                      type="button"
                      onClick={() => setPage('commands')}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: '#52525B',
                        background: '#F4F4F6',
                      }}
                    >
                      <ArrowLeft size={14} />
                    </button>
                  )}
                  <strong style={{ fontSize: 13, color: '#18181B' }}>
                    上下文用量
                  </strong>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '6px 4px',
                  }}
                >
                  <UsageRing fraction={usageFraction} size={40} />
                  <div>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: '#18181B',
                      }}
                    >
                      {usagePercentLabel}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: '#7A7A84',
                        marginTop: 2,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {usageTokensLabel}
                    </div>
                    {cacheRate && (
                      <div
                        style={{
                          fontSize: 11,
                          color: '#047857',
                          marginTop: 2,
                        }}
                      >
                        Cache 命中 {cacheRate}
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setPaletteOpen(false);
                    onOpenContextDetails();
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 11px',
                    borderRadius: 11,
                    background: '#F7F7F9',
                    border: '1px solid #ECECF0',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: '#18181B',
                  }}
                >
                  <span>查看用量明细</span>
                  <ArrowUpRight size={14} color="#52525B" />
                </button>
              </div>
            )}

            {/* PAGE 5: Reference Picker (/ref) */}
            {page === 'ref' && (
              <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => setPage('commands')}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#52525B',
                      background: '#F4F4F6',
                    }}
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <strong style={{ fontSize: 13, color: '#18181B' }}>
                    引用消息
                  </strong>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 10px',
                    borderRadius: 10,
                    border: '1px solid #E4E4E9',
                    background: '#FFFFFF',
                  }}
                >
                  <Search size={13} color="#9A9AA3" />
                  <input
                    autoFocus
                    value={refQuery}
                    onChange={(e) => setRefQuery(e.target.value)}
                    placeholder="搜索当前对话的消息..."
                    style={{ flex: 1, fontSize: 12.5, color: '#18181B' }}
                  />
                </div>

                <div
                  className="clean-scroll"
                  style={{
                    maxHeight: 220,
                    overflowY: 'auto',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 3,
                  }}
                >
                  {filteredRefs.length > 0 ? (
                    filteredRefs.map((item) => (
                      <button
                        key={item.messageId}
                        type="button"
                        onClick={() => {
                          onChangeQuotedMessage(item);
                          setPaletteOpen(false);
                          textareaRef.current?.focus();
                        }}
                        style={{
                          width: '100%',
                          padding: '8px 10px',
                          borderRadius: 10,
                          textAlign: 'left',
                          background: 'transparent',
                        }}
                        onMouseEnter={(e) => {
                          e.currentTarget.style.background = '#F3F4F6';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: '#18181B',
                          }}
                        >
                          {item.speaker}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: '#6E6E77',
                            marginTop: 2,
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                          }}
                        >
                          {item.text}
                        </div>
                      </button>
                    ))
                  ) : (
                    <div
                      style={{
                        padding: '16px 8px',
                        textAlign: 'center',
                        fontSize: 12,
                        color: '#8E8E95',
                      }}
                    >
                      当前对话没有可引用的消息
                    </div>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Floating Pure-Grok Pill Composer */}
      <div
        style={{
          background: '#FFFFFF',
          borderRadius: 26,
          border: focused ? '1px solid #CFCFD8' : '1px solid #EAEAEF',
          boxShadow: focused
            ? '0 8px 28px rgba(0,0,0,0.075), 0 0 0 3px rgba(24,24,27,0.035)'
            : '0 4px 20px rgba(0,0,0,0.045)',
          padding: '6px 10px 5px 12px',
          transition: 'border-color 160ms ease, box-shadow 180ms ease',
        }}
      >
        {/* Mounted Draft Modifiers: Quote, Plan, Skill, Attachments */}
        <AnimatePresence initial={false}>
          {(quotedMessage || planMode || activeSkill || teamName || attachments.length > 0) && (
            <motion.div
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              style={{
                overflow: 'hidden',
                marginBottom: 5,
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <AnimatePresence initial={false}>
                {teamName && (
                  <motion.div
                    key="team-template"
                    initial={{ opacity: 0, y: -3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    style={{ display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-start',
                      gap: 6, maxWidth: '100%', padding: '2px 8px', borderRadius: 9,
                      background: '#F2F2F5', color: '#3F3F46', fontSize: 12 }}
                  >
                    <UsersRound size={13} style={{ flexShrink: 0 }} />
                    <span title={teamName} style={{ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>
                      团队 · {teamName}
                    </span>
                    {teamDraft && (
                      <button type="button" aria-label="移除团队模板" onClick={() => live?.removeTeamDraft()}
                        style={{ display: 'inline-flex', alignItems: 'center', padding: '2px', flexShrink: 0 }}>
                        <X size={12} />
                      </button>
                    )}
                  </motion.div>
                )}
                {quotedMessage && (
                  <motion.div
                    key="quoted"
                    initial={{ opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={GROK_SPRING_SNAPPY}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 11,
                      background: '#F6F6F8',
                      borderLeft: '2.5px solid #18181B',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 11,
                          fontWeight: 600,
                          color: '#52525B',
                        }}
                      >
                        引用 · {quotedMessage.speaker}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: '#71717A',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {quotedMessage.text}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => onChangeQuotedMessage(null)}
                      style={{ color: '#8E8E95', flexShrink: 0 }}
                    >
                      <X size={13} />
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>

              {(planMode || activeSkill || attachments.length > 0) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                  <AnimatePresence initial={false}>
                    {planMode && (
                      <motion.span
                        key="plan"
                        layout
                        initial={{ opacity: 0, scale: 0.86, y: -4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.86, y: -4 }}
                        transition={GROK_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: '#18181B',
                          color: '#FFFFFF',
                          fontSize: 11.5,
                          fontWeight: 500,
                        }}
                      >
                        <ClipboardList size={12} />
                        先规划再执行
                        <button
                          type="button"
                          onClick={() => onChangePlanMode(false)}
                          style={{
                            display: 'inline-flex',
                            color: 'rgba(255,255,255,0.75)',
                          }}
                        >
                          <X size={12} />
                        </button>
                      </motion.span>
                    )}

                    {activeSkill && (
                      <motion.span
                        key={`skill-${activeSkill.id}`}
                        layout
                        initial={{ opacity: 0, scale: 0.86, y: -4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.86, y: -4 }}
                        transition={GROK_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: '#F4F4F7',
                          border: '1px solid #E2E2E8',
                          color: '#18181B',
                          fontSize: 11.5,
                          fontWeight: 600,
                          fontFamily:
                            'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        <Box size={12} color="#52525B" />/{activeSkill.name}
                        <button
                          type="button"
                          onClick={() => onChangeSkill(null)}
                          style={{ display: 'inline-flex', color: '#71717A' }}
                        >
                          <X size={12} />
                        </button>
                      </motion.span>
                    )}

                    {attachments.map((file) => (
                      <motion.span
                        key={file.id}
                        layout
                        initial={{ opacity: 0, scale: 0.86, y: -4 }}
                        animate={{ opacity: 1, scale: 1, y: 0 }}
                        exit={{ opacity: 0, scale: 0.86, y: -4 }}
                        transition={GROK_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: '#F7F7F5',
                          border: '1px solid #E5E5EB',
                          color: '#27272A',
                          fontSize: 11.5,
                          maxWidth: '100%',
                        }}
                      >
                        <FileText size={12} color="#6E6E77" />
                        <span
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {file.name}
                        </span>
                        <span style={{ fontSize: 10.5, color: '#9A9AA3' }}>
                          {formatBytes(file.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          onClick={() => onRemoveAttachment(file.id)}
                          style={{ display: 'inline-flex', color: '#8E8E95' }}
                        >
                          <X size={12} />
                        </button>
                      </motion.span>
                    ))}
                  </AnimatePresence>
                </div>
              )}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Textarea */}
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          placeholder={placeholder}
          onFocus={() => {
            setFocused(true);
            if (draft.trim()) onListeningChange(true);
          }}
          onBlur={() => {
            setFocused(false);
            onListeningChange(false);
          }}
          onChange={(e) => {
            onDraftChange(e.target.value);
            onListeningChange(e.target.value.trim().length > 0);
          }}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files);
            if (files.length && live) {
              event.preventDefault();
              attachFiles(files);
            }
          }}
          onKeyDown={handleKeyDown}
          style={{
            width: '100%',
            display: 'block',
            resize: 'none',
            border: 'none',
            outline: 'none',
            background: 'transparent',
            fontSize: 13.8,
            lineHeight: 1.4,
            color: '#18181B',
            padding: '1px 2px 2px',
            minHeight: 23,
            maxHeight: 136,
          }}
        />

        {/* Bottom Action Toolbar: + | Model | Approval  ...  UsageRing | Send/Stop */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            paddingTop: 1,
          }}
        >
          {/* Left Controls */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F2F2F5', color: '#18181B' }}
              whileTap={{ scale: 0.92 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'plus'
                    ? '#EFEFF3'
                    : 'rgba(242, 242, 245, 0)',
                color:
                  paletteOpen && paletteSource === 'plus'
                    ? '#18181B'
                    : '#52525B',
              }}
              transition={GROK_SPRING_SNAPPY}
              onClick={() => openTrigger('plus')}
              title="对话操作与 / 命令菜单"
              style={{
                width: 27,
                height: 27,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <motion.span
                animate={{
                  rotate: paletteOpen && paletteSource === 'plus' ? 45 : 0,
                }}
                transition={GROK_SPRING_SNAPPY}
                style={{ display: 'inline-flex' }}
              >
                <Plus size={17} />
              </motion.span>
            </motion.button>

            {/* Model Selector Pill */}
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F2F2F5' }}
              whileTap={{ scale: 0.97 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'model'
                    ? '#EFEFF3'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={GROK_SPRING_SNAPPY}
              onClick={() => openTrigger('model')}
              title={`模型连接 · ${modelId}（思考强度：${formatEffortLabel(effort)}）`}
              style={{
                height: 26,
                padding: '0 10px',
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                fontWeight: 500,
                color: '#3F3F46',
                whiteSpace: 'nowrap',
              }}
            >
              <SlidersHorizontal size={13.5} color="#71717A" />
              <span>{modelId}</span>
              {effort !== null && (
                <span
                  style={{
                    fontSize: 10.5,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: '#ECECF1',
                    color: '#3F3F46',
                  }}
                >
                  {EFFORT_LABELS[effort]}
                </span>
              )}
            </motion.button>

            {/* Approval Policy Pill */}
            <motion.button
              type="button"
              whileHover={{
                backgroundColor:
                  approvalMode === 'full' ? '#FEE2E2' : '#F2F2F5',
              }}
              whileTap={{ scale: 0.97 }}
              onClick={() => openTrigger('permissions')}
              title={
                approvalMode === 'full'
                  ? '审批策略：无需审批（点击切换）'
                  : '审批策略：请求批准（点击切换）'
              }
              style={{
                height: 26,
                padding: '0 10px',
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 12.5,
                fontWeight: 500,
                color: approvalMode === 'full' ? '#C93B3B' : '#3F3F46',
                whiteSpace: 'nowrap',
              }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'permissions'
                    ? approvalMode === 'full'
                      ? '#FEE2E2'
                      : '#EFEFF3'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={GROK_SPRING_SNAPPY}
            >
              {approvalMode === 'full' ? (
                <ShieldOff size={13.5} color="#C93B3B" />
              ) : (
                <Hand size={13.5} color="#52525B" />
              )}
              <span>{approvalMode === 'full' ? '无需审批' : '请求批准'}</span>
            </motion.button>
          </div>

          {/* Right Controls: UsageRing + Send/Stop Button */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F2F2F5' }}
              whileTap={{ scale: 0.92 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'context'
                    ? '#EFEFF3'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={GROK_SPRING_SNAPPY}
              onClick={() => openTrigger('context')}
              title={['上下文用量', usagePercentLabel, usageTokensLabel].filter(Boolean).join(' · ')}
              style={{
                width: 27,
                height: 27,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <UsageRing fraction={usageFraction} size={19} />
            </motion.button>

            {isStreaming ? (
              <motion.button
                type="button"
                whileHover={{ scale: 1.05 }}
                whileTap={{ scale: 0.92 }}
                onClick={onStopStreaming}
                title="终止当前生成"
                style={{
                  width: 27,
                  height: 27,
                  borderRadius: 999,
                  background: '#18181B',
                  color: '#FFFFFF',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Square size={12} fill="currentColor" />
              </motion.button>
            ) : (
              <motion.button
                type="button"
                disabled={!canSend}
                whileHover={canSend ? { scale: 1.06 } : undefined}
                whileTap={canSend ? { scale: 0.92 } : undefined}
                onClick={submitMessage}
                title={
                  canSend
                    ? sendShortcut === 'enter'
                      ? '发送消息 · Enter'
                      : '发送消息 · ⌘+Enter'
                    : '输入内容后可发送'
                }
                style={{
                  width: 27,
                  height: 27,
                  borderRadius: 999,
                  background: '#18181B',
                  color: '#FFFFFF',
                  opacity: canSend ? 1 : 0.32,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  cursor: canSend ? 'pointer' : 'default',
                  transition: 'transform 150ms ease, opacity 150ms ease',
                }}
              >
                <ArrowUp size={16} strokeWidth={2.2} />
              </motion.button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
