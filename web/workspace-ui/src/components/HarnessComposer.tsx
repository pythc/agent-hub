import type { RunFacts } from '../live/contracts';
import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotionConfig } from 'framer-motion';
import {
  ArrowLeft,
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
  Search,
  ShieldCheck,
  ShieldOff,
  SlidersHorizontal,
  UsersRound,
  X,
  type LucideIcon,
} from 'lucide-react';
import {
  ApprovalMode,
  AttachedFileItem,
  ChatSkillItem,
  ContextUsageSnapshot,
  contextWindowLabel,
  formatEffortLabel,
  QuotedMessageRef,
  ReasoningEffort,
  SendShortcutMode,
} from '../data/harness';
import { approvalOptions } from '../live/approval-options';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { useUiText } from '../live/interfaceText';
import { quoteSpeaker } from '../live/peer-label';
import { useWorkspaceData } from '../live/WorkspaceData';
import { ChatComposerInput, ChatComposerSend, isComposerSend } from './ChatComposer';
import { droppedAttachments, fileDrag } from './composer-drop';
import { ComposerModelPicker } from './ComposerModelPicker';
import { draftDisplay, withoutReference } from '../live/draft-display';
import { PatchDraftBar } from './PatchDraftBar';
import { DraftNotices } from './DraftNotices';
import { RoppoTodoList } from './RoppoTodoList';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';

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


export interface UsageRingProps {
  fraction: number | null;
  size?: number;
}

export const UsageRing: React.FC<UsageRingProps> = ({ fraction, size = 18 }) => {
  const clamped = fraction === null ? null : Math.min(1, Math.max(0, fraction));
  const strokeColor =
    clamped === null
      ? 'var(--workspace-subtle, #A1A1AA)'
      : clamped >= 0.88
        ? 'var(--workspace-danger, #DC2626)'
        : clamped >= 0.72
          ? 'var(--workspace-warning, #D97706)'
          : 'var(--workspace-control-ink, #18181B)';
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
        stroke={clamped === null ? 'var(--workspace-subtle, #B4B4BC)' : 'var(--workspace-border-strong, #E4E4EA)'}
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
    steering?: { runId: string; expectedTurnId: string };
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
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [paletteSource, setPaletteSource] = useState<
    'slash' | 'plus' | 'model' | 'permissions' | 'context'
  >('plus');
  const [selectedPage, setPage] = useState<PalettePage>('commands');
  const [previewContext, setPreviewContext] = useState(false);
  const previewTimer = useRef<number>();
  const previewing = previewContext && !paletteOpen;
  const page = previewing ? 'context' : selectedPage;
  const paletteVisible = paletteOpen || previewing;
  const cancelPreviewTimer = () => window.clearTimeout(previewTimer.current);
  const dismissPreview = () => {
    cancelPreviewTimer();
    setPreviewContext(false);
  };
  const schedulePreview = (show: boolean) => {
    cancelPreviewTimer();
    if (!paletteOpen) previewTimer.current = window.setTimeout(() => setPreviewContext(show), show ? 250 : 180);
  };
  useEffect(() => {
    if (paletteOpen) dismissPreview();
    return cancelPreviewTimer;
  }, [paletteOpen]);
  const [activeIndex, setActiveIndex] = useState(0);

  const live = useWorkspaceData();
  const t = useUiText();
  const reduceMotion = useReducedMotionConfig();
  const { language } = useInterfacePreferences();
  const effortLabel = formatEffortLabel(effort, language);
  const approvalLabel = t(approvalMode === 'full' ? '无需审批' : '请求批准');
  const approvalTitle = t('审批策略：{mode}（点击切换）').replace('{mode}', approvalLabel);
  const [draggingFiles, setDraggingFiles] = useState(false);
  const currentRun = live?.current?.run?.id;
  const todo = live?.current?.publicPlans?.find(plan => plan.todo && plan.runId === currentRun && plan.steps.length);
  const teamDraft = live?.teamDraft;
  const teamName = teamDraft?.name ?? live?.selectedRow?.team?.name;
  const loadingTeam = !!live?.readingTeam;
  const skills = live?.skills ?? [];
  // Reference picker sub-state
  const [refQuery, setRefQuery] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const marks = live?.composer.text === draft ? live.composer.patches : undefined;
  const display = useMemo(() => marks?.length ? draftDisplay(draft, marks) : null, [draft, marks]);
  const [expandedFor, setExpandedFor] = useState<string>();
  const expanded = !!live && expandedFor === live.selected;
  const compact = !expanded && display?.items.length ? display : null;
  useEffect(() => {
    if (!display?.items.length || !expanded) setExpandedFor(undefined);
  }, [display?.items.length, expanded]);
  const restoreCaret = useRef<{ draft: string; caret: number }>();
  useLayoutEffect(() => {
    const next = restoreCaret.current;
    restoreCaret.current = undefined;
    if (next?.draft === draft && document.activeElement === textareaRef.current)
      textareaRef.current?.setSelectionRange(next.caret, next.caret);
  }, [draft]);
  const copyLinks = (event: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!compact) return;
    const { selectionStart, selectionEnd } = event.currentTarget;
    const original = compact.copy(selectionStart, selectionEnd);
    if (!original) return;
    event.preventDefault();
    event.clipboardData.setData('text/plain', original);
    if (event.type === 'cut') {
      const next = compact.edit(compact.text.slice(0, selectionStart) + compact.text.slice(selectionEnd));
      restoreCaret.current = { draft: next, caret: selectionStart };
      onDraftChange(next);
    }
  };
  const fileInputRef = useRef<HTMLInputElement>(null);
  const policyTrigger = useRef<HTMLButtonElement>(null);
  const policyOpen = paletteOpen && page === 'permissions';

  // The menu sits above the input. A multi-line draft and the soft keyboard
  // can leave far less room than a page-relative max-height would suggest.
  useLayoutEffect(() => {
    const box = containerRef.current;
    if (!box || !paletteOpen) return;
    const viewport = window.visualViewport;
    const fit = () => {
      const space = box.getBoundingClientRect().top - (viewport?.offsetTop ?? 0) - 24;
      box.style.setProperty('--palette-space', Math.max(80, Math.floor(space)) + 'px');
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    viewport?.addEventListener('resize', fit);
    viewport?.addEventListener('scroll', fit);
    window.addEventListener('resize', fit);
    return () => {
      observer.disconnect();
      viewport?.removeEventListener('resize', fit);
      viewport?.removeEventListener('scroll', fit);
      window.removeEventListener('resize', fit);
    };
  }, [paletteOpen]);

  useLayoutEffect(() => {
    if (!policyOpen) return;
    const choice = containerRef.current?.querySelector<HTMLButtonElement>('.composer-policies [aria-pressed=true]');
    choice?.focus({ preventScroll: true });
    choice?.scrollIntoView({ block: 'nearest' });
  }, [policyOpen]);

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
    if (!paletteVisible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      if (policyOpen) policyTrigger.current?.focus({ preventScroll: true });
      dismissPreview();
      setPaletteOpen(false);
      slashDismissedRef.current = slashQuery;
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [paletteVisible, policyOpen, slashQuery]);

  // Click outside to close palette
  useEffect(() => {
    if (!paletteVisible) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        containerRef.current &&
        !containerRef.current.contains(e.target)
      ) {
        dismissPreview();
        setPaletteOpen(false);
        slashDismissedRef.current = slashQuery;
      }
    };
    document.addEventListener('pointerdown', handlePointerDown);
    return () => document.removeEventListener('pointerdown', handlePointerDown);
  }, [paletteVisible, slashQuery]);

  // Matching slash commands & skills
  const query = paletteSource === 'slash' ? (slashQuery ?? '') : '';
  const filteredCommands = useMemo(
    () =>
      SLASH_COMMANDS.map(c => ({ ...c, title: t(c.id === 'team-template' && teamDraft ? '更换团队模板' : c.title) }))
        .filter(c => !query || c.id.startsWith(query) || c.title.toLowerCase().includes(query)),
    [query, teamDraft, t]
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
  const compactionLabel = usage.compaction && t(({
    running: '正在压缩上下文…',
    completed: '本轮已压缩上下文',
    unchanged: '本轮没有可压缩的历史内容',
    failed: '上下文压缩未完成',
  } as const)[usage.compaction]);
  const usagePercentLabel = knownFraction != null
    ? t('已用 {rate}').replace('{rate}', (knownFraction * 100).toFixed(1) + '%')
    : t(usage.inputTokens == null ? '暂无用量记录' : '窗口上限未知');
  const windowLabel = t(contextWindowLabel(usage.capacitySource) ?? '');
  const usageTokensLabel =
    usage.inputTokens != null
      ? [usage.inputTokens, ...(usage.capacity > 0 ? [usage.capacity] : [])].map(value => value.toLocaleString(language)).join(' / ') + ' tokens'
      : usage.capacity > 0 ? t('窗口上限') + ' ' + usage.capacity.toLocaleString(language) + ' tokens' : t('窗口上限未知');
  const cacheRate =
    usage.cachedInputTokens != null &&
    usage.inputTokens &&
    usage.inputTokens > 0
      ? `${((usage.cachedInputTokens / usage.inputTokens) * 100).toFixed(1)}%`
      : null;

  const filteredRefs = useMemo(() => {
    const q = refQuery.trim().toLowerCase();
    return referenceCandidates.filter(
      (r) =>
        !q ||
        r.text.toLowerCase().includes(q) ||
        quoteSpeaker(r, t).toLowerCase().includes(q)
    );
  }, [referenceCandidates, refQuery, t]);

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

  const filesReady = !live || live.attachmentStatus === 'ready';
  const canSend =
    !isStreaming && filesReady && !live?.uploading && !loadingTeam &&
    (draft.trim().length > 0 || attachments.length > 0 || activeSkill !== null);

  const attachFiles = (files: File[]) => onAddAttachments(files.map(file => ({
    id: crypto.randomUUID(), name: file.name, sizeBytes: file.size, file,
  })));

  // Pi separates steering a live turn from queuing a follow-up.
  const reply = live?.current?.reply;
  const liveText = isStreaming && filesReady && live?.selected === live?.current?.conversation.id && !live?.isSending &&
    live?.current?.conversation.executionMode === 'direct' && reply?.state === 'running' && !live.uploading && !loadingTeam && !teamDraft && !attachments.length &&
    !activeSkill && !quotedMessage && !planMode && !!draft.trim() && !/^\/plan(?:\s|$)/i.test(draft.trim());
  const steering = liveText && reply?.steeringTurnId
    ? { runId: reply.runId, expectedTurnId: reply.steeringTurnId } : undefined;
  const submitMessage = (followUp = false) => {
    if (isStreaming ? !(followUp ? liveText : steering) : !canSend) return;
    const textToSend =
      draft.trim() ||
      (activeSkill ? activeSkill.promptHint : `已附加 ${attachments.length} 个文件，请帮我分析。`);
    onSend({
      ...(!followUp && steering ? { steering } : {}),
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
    if (compact && live && marks && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey &&
        (e.key === 'Backspace' || e.key === 'Delete') && e.currentTarget.selectionStart === e.currentTarget.selectionEnd) {
      const pos = e.currentTarget.selectionStart;
      const item = compact.items.find(m => e.key === 'Backspace' ? m.end === pos : m.start === pos);
      if (item) {
        e.preventDefault();
        const next = withoutReference(draft, item.original, marks).text;
        const line = compact.text.lastIndexOf('\n', item.start - 1) + 1;
        const caret = compact.text.slice(line, item.start) === item.lead ? line : item.start;
        restoreCaret.current = { draft: next, caret };
        live.composer.removePatch(item.original);
        return;
      }
    }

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

    if (liveText && e.key === 'Enter' && e.altKey && !e.shiftKey) {
      e.preventDefault();
      submitMessage(true);
      return;
    }
    if (isComposerSend(e, sendShortcut)) {
      e.preventDefault();
      submitMessage();
    }
  };

  const modelPage = page === 'model' || page === 'model-list';
  const isNestedSubpage = !previewing &&
    (paletteSource === 'plus' || paletteSource === 'slash') &&
    page !== 'commands';

  return (
    <div ref={containerRef} className="chat-composer">
      {live?.current?.run?.runFacts && <RunFactsLine facts={live.current.run.runFacts} />}
      {/* Hidden real file picker for /attach */}
      <input
        ref={fileInputRef}
        type="file"
        aria-label={t('选择消息附件')}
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
        {paletteVisible && (
          <motion.div
            key="harness-composer-palette"
            onPointerEnter={previewing ? cancelPreviewTimer : undefined}
            onPointerLeave={previewing ? () => schedulePreview(false) : undefined}
            initial={modelPage ? { opacity: 0, transform: 'translateY(6px)' } : { opacity: 0, y: 10, scale: 0.97 }}
            animate={modelPage ? { opacity: 1, transform: 'translateY(0px)' } : { opacity: 1, y: 0, scale: 1 }}
            exit={modelPage ? { opacity: 0, transform: 'translateY(4px)' } : { opacity: 0, y: 8, scale: 0.97 }}
            transition={modelPage
              ? { duration: 0.16, ease: [0.22, 0.75, 0.25, 1] }
              : ROPPO_SPRING_SNAPPY}
            style={{
              position: 'absolute',
              bottom: 'calc(100% + 10px)',
              left: page === 'context' ? 'auto' : 0,
              right: page === 'context' ? 0 : 'auto',
              transformOrigin: page === 'context' ? 'bottom right' : 'bottom left',
              width: modelPage ? 306 : page === 'ref' ? 380 : page === 'context' ? 300 : 316,
              maxWidth: '100%',
              background: modelPage ? 'var(--workspace-control, #FFFFFF)' : 'var(--workspace-control, rgba(255, 255, 255, 0.97))',
              backdropFilter: modelPage ? undefined : 'blur(20px)',
              WebkitBackdropFilter: modelPage ? undefined : 'blur(20px)',
              border: '1px solid var(--workspace-border, #E4E4EA)',
              borderRadius: modelPage ? 15 : 18,
              boxShadow: modelPage ? 'var(--shadow-popover)'
                : '0 18px 46px rgba(0, 0, 0, 0.11), 0 2px 6px rgba(0, 0, 0, 0.04)',
              overflow: modelPage ? 'visible' : 'hidden',
              zIndex: 60,
            }}
          >
            {/* PAGE 1: Commands + Skills list */}
            {page === 'commands' && (
              <div
                className="clean-scroll"
                style={{
                  maxHeight: 'min(360px, var(--palette-space, 48dvh))',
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
                        background: active ? 'var(--workspace-control-hover, #F2F3F6)' : 'transparent',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 9,
                        textAlign: 'left',
                        color: 'var(--workspace-control-ink, #18181B)',
                        fontSize: 13,
                      }}
                    >
                      <Icon size={15} color="var(--workspace-subtle, #52525B)" />
                      <span style={{ flex: 1, fontWeight: 500 }}>
                        {cmd.title}
                      </span>
                      {paletteSource === 'slash' ? (
                        <span
                          style={{
                            fontSize: 11.5,
                            color: 'var(--workspace-subtle, #8E8E95)',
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
                              approvalMode === 'full' ? 'var(--workspace-danger, #C93B3B)' : 'var(--workspace-subtle, #6E6E77)',
                            fontWeight: 500,
                          }}
                        >
                          {approvalLabel}
                        </span>
                      ) : cmd.id === 'plan' && planMode ? (
                        <Check size={14} color="var(--workspace-control-ink, #18181B)" />
                      ) : null}
                      {cmd.hasChevron && (
                        <ChevronRight size={13} color="var(--workspace-subtle, #A1A1AA)" />
                      )}
                    </button>
                  );
                })}

                {filteredSkills.length > 0 && (
                  <div style={{ marginTop: 4, paddingTop: 6, borderTop: '1px solid var(--workspace-control-hover, #F0F0F4)' }}>
                    <div
                      style={{
                        padding: '2px 10px 4px',
                        fontSize: 11,
                        fontWeight: 600,
                        color: 'var(--workspace-subtle, #9A9AA3)',
                      }}
                    >
                      {t('技能')}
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
                            background: active ? 'var(--workspace-control-hover, #F2F3F6)' : 'transparent',
                            display: 'flex',
                            alignItems: 'center',
                            gap: 9,
                            textAlign: 'left',
                          }}
                        >
                          <Box size={15} color="var(--workspace-subtle, #52525B)" style={{ flexShrink: 0 }} />
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div
                              style={{
                                fontSize: 12.5,
                                fontWeight: 600,
                                color: 'var(--workspace-control-ink, #18181B)',
                                fontFamily:
                                  'ui-monospace, SFMono-Regular, Menlo, monospace',
                              }}
                            >
                              /{skill.name}
                            </div>
                            <div
                              style={{
                                fontSize: 11,
                                color: 'var(--workspace-subtle, #7A7A84)',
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
                              color: 'var(--workspace-subtle, #9A9AA3)',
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
                      color: 'var(--workspace-subtle, #8E8E95)',
                    }}
                  >
                    {t('没有匹配的命令或技能')}
                  </div>
                )}
              </div>
            )}

            {modelPage && (
              <ComposerModelPicker
                browsing={page === 'model-list'}
                backendId={backendId}
                modelId={modelId}
                effort={effort}
                onBrowse={value => setPage(value ? 'model-list' : 'model')}
                onOpenSettings={live ? () => {
                  setPaletteOpen(false);
                  live.openSettings('models');
                } : undefined}
                onBackToCommands={isNestedSubpage ? () => setPage('commands') : undefined}
                onChooseModel={(backend, model) => {
                  onChangeModel(backend, model, null);
                  setPaletteOpen(false);
                }}
                onChooseEffort={next => onChangeModel(backendId, modelId, next)}
              />
            )}

            {/* PAGE 3: Approval Policy (请求批准 / 无需审批) */}
            {page === 'permissions' && (
              <div className="composer-policies clean-scroll" role="group" aria-label={t('审批策略')}>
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
                      aria-label={t('返回对话操作')} onClick={() => setPage('commands')}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--workspace-subtle, #52525B)',
                        background: 'var(--workspace-control-hover, #F4F4F6)',
                      }}
                    >
                      <ArrowLeft size={14} />
                    </button>
                  )}
                  <strong style={{ fontSize: 13, color: 'var(--workspace-control-ink, #18181B)' }}>
                    {t('新任务的默认审批策略')}
                  </strong>
                </div>

                {approvalOptions.map(({ value: id, label, description }) => {
                  const Icon = id === 'full' ? ShieldOff : Hand;
                  const accent = id === 'full' ? 'var(--workspace-danger, #C93B3B)' : 'var(--workspace-control-ink, #18181B)';
                  const checked = approvalMode === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={checked}
                      onClick={() => {
                        if (!checked) onChangeApprovalMode(id);
                        policyTrigger.current?.focus({ preventScroll: true });
                        setPaletteOpen(false);
                      }}
                      style={{
                        width: '100%',
                        padding: '10px 11px',
                        borderRadius: 12,
                        border: checked
                          ? `1px solid ${id === 'full' ? 'var(--workspace-danger-border, #F3C5C5)' : 'var(--workspace-border-strong, #D4D4DD)'}`
                          : '1px solid transparent',
                        background: checked
                          ? id === 'full'
                            ? 'var(--workspace-danger-bg, #FEF2F2)'
                            : 'var(--workspace-control-hover, #F4F4F7)'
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
                          {t(label)}
                        </div>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--workspace-subtle, #6E6E77)',
                            marginTop: 2,
                            lineHeight: 1.45,
                          }}
                        >
                          {t(description)}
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
                      aria-label={t('返回对话操作')} onClick={() => setPage('commands')}
                      style={{
                        width: 24,
                        height: 24,
                        borderRadius: 8,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        color: 'var(--workspace-subtle, #52525B)',
                        background: 'var(--workspace-control-hover, #F4F4F6)',
                      }}
                    >
                      <ArrowLeft size={14} />
                    </button>
                  )}
                  <strong style={{ fontSize: 13, color: 'var(--workspace-control-ink, #18181B)' }}>
                    {t('上下文用量')}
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
                  <UsageRing fraction={knownFraction} size={40} />
                  <div>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: 'var(--workspace-control-ink, #18181B)',
                      }}
                    >
                      {usagePercentLabel}
                    </div>
                    <div
                      style={{
                        fontSize: 11.5,
                        color: 'var(--workspace-subtle, #7A7A84)',
                        marginTop: 2,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                    >
                      {usageTokensLabel}
                    </div>
                    {windowLabel && <div className="context-state">{windowLabel}</div>}
                    {compactionLabel && <div className="context-state">{compactionLabel}</div>}
                    {cacheRate && (
                      <div
                        style={{
                          fontSize: 11,
                          color: 'var(--workspace-success, #047857)',
                          marginTop: 2,
                        }}
                      >
                        {t('Cache 命中')} {cacheRate}
                      </div>
                    )}
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setPaletteOpen(false);
                    dismissPreview();
                    onOpenContextDetails();
                  }}
                  style={{
                    width: '100%',
                    padding: '8px 11px',
                    borderRadius: 11,
                    background: 'var(--workspace-control-hover, #F7F7F9)',
                    border: '1px solid var(--workspace-border, #ECECF0)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: 'var(--workspace-control-ink, #18181B)',
                  }}
                >
                  <span>{t('查看用量明细')}</span>
                  <ArrowUpRight size={14} color="var(--workspace-subtle, #52525B)" />
                </button>
              </div>
            )}

            {/* PAGE 5: Reference Picker (/ref) */}
            {page === 'ref' && (
              <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <button
                    type="button"
                    aria-label={t('返回对话操作')} onClick={() => setPage('commands')}
                    style={{
                      width: 24,
                      height: 24,
                      borderRadius: 8,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--workspace-subtle, #52525B)',
                      background: 'var(--workspace-control-hover, #F4F4F6)',
                    }}
                  >
                    <ArrowLeft size={14} />
                  </button>
                  <strong style={{ fontSize: 13, color: 'var(--workspace-control-ink, #18181B)' }}>
                    {t('引用消息')}
                  </strong>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 10px',
                    borderRadius: 10,
                    border: '1px solid var(--workspace-border, #E4E4E9)',
                    background: 'var(--workspace-control, #FFFFFF)',
                  }}
                >
                  <Search size={13} color="var(--workspace-subtle, #9A9AA3)" />
                  <input
                    autoFocus
                    value={refQuery}
                    onChange={(e) => setRefQuery(e.target.value)}
                    placeholder={t('搜索当前对话的消息...')}
                    style={{ flex: 1, fontSize: 12.5, color: 'var(--workspace-control-ink, #18181B)' }}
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
                          e.currentTarget.style.background = 'var(--workspace-control-hover, #F3F4F6)';
                        }}
                        onMouseLeave={(e) => {
                          e.currentTarget.style.background = 'transparent';
                        }}
                      >
                        <div
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: 'var(--workspace-control-ink, #18181B)',
                          }}
                        >
                          {quoteSpeaker(item, t)}
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: 'var(--workspace-subtle, #6E6E77)',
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
                        color: 'var(--workspace-subtle, #8E8E95)',
                      }}
                    >
                      {t('当前对话没有可引用的消息')}
                    </div>
                  )}
                </div>
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>

      <div
        className="chat-composer-frame"
        data-dragging-files={draggingFiles || undefined}
        onDragOver={event => {
          if (!live) return;
          const files = fileDrag(event.dataTransfer);
          // An image dragged from another tab may only expose HTML until drop.
          if (!files && !event.dataTransfer.types.includes('text/html')) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = 'copy';
          setDraggingFiles(files);
        }}
        onDragLeave={event => {
          if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
          setDraggingFiles(false);
        }}
        onDrop={event => {
          setDraggingFiles(false);
          if (!live) return;
          const files = droppedAttachments(event.dataTransfer);
          if (!files) return;
          event.preventDefault();
          event.stopPropagation();
          if (!files.length) {
            live.report(t('没有收到图片文件。请复制图片后粘贴，或把图片保存到本地再拖入。'));
            return;
          }
          attachFiles(files);
          textareaRef.current?.focus({ preventScroll: true });
        }}
      >
        {todo && <RoppoTodoList key={todo.id} todo={todo} />}
        {live && <DraftNotices key={live.selected} live={live} />}

        {/* Mounted Draft Modifiers: Quote, Plan, Skill, Attachments */}
        <AnimatePresence initial={false}>
          {(quotedMessage || planMode || activeSkill || teamName || attachments.length > 0) && (
            <motion.div
              initial={reduceMotion ? false : { height: 0, opacity: 0 }}
              animate={{ height: 'auto', opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={reduceMotion ? { duration: 0 } : undefined}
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
                      background: 'var(--workspace-control-hover, #F2F2F5)', color: 'var(--workspace-control-ink, #3F3F46)', fontSize: 12 }}
                  >
                    <UsersRound size={13} style={{ flexShrink: 0 }} />
                    <span title={teamName} style={{ whiteSpace: 'nowrap', textOverflow: 'ellipsis', overflow: 'hidden' }}>
                      {t('团队')} · {teamName}
                    </span>
                    {teamDraft && (
                      <button type="button" aria-label={t('移除团队模板')} onClick={() => live?.removeTeamDraft()}
                        style={{ display: 'inline-flex', alignItems: 'center', padding: '2px', flexShrink: 0 }}>
                        <X size={12} />
                      </button>
                    )}
                  </motion.div>
                )}
                {quotedMessage && (
                  <motion.div
                    key="quoted"
                    className="composer-quote"
                    initial={reduceMotion ? false : { opacity: 0, y: -6, scale: 0.98 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, y: -6, scale: 0.98 }}
                    transition={reduceMotion ? { duration: 0 } : ROPPO_SPRING_SNAPPY}
                    style={{
                      padding: '6px 10px',
                      borderRadius: 11,
                      background: 'var(--workspace-control-hover, #F6F6F8)',
                      borderLeft: '2.5px solid var(--workspace-control-ink, #18181B)',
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
                          color: 'var(--workspace-subtle, #52525B)',
                        }}
                      >
                        {t('引用')} · {quoteSpeaker(quotedMessage, t)}
                      </div>
                      <div
                        style={{
                          fontSize: 12,
                          color: 'var(--workspace-subtle, #71717A)',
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
                      className="composer-remove-quote"
                      aria-label={t('取消引用')}
                      title={t('取消引用')}
                      onClick={() => {
                        onChangeQuotedMessage(null);
                        textareaRef.current?.focus({ preventScroll: true });
                      }}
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
                        transition={ROPPO_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: 'var(--workspace-control-hover, #18181B)',
                          color: 'var(--workspace-control-ink, #FFFFFF)',
                          fontSize: 11.5,
                          fontWeight: 500,
                        }}
                      >
                        <ClipboardList size={12} />
                        {t('先规划再执行')}
                        <button
                          type="button"
                          onClick={() => onChangePlanMode(false)}
                          style={{
                            display: 'inline-flex',
                            color: 'var(--workspace-subtle, rgba(255,255,255,0.75))',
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
                        transition={ROPPO_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: 'var(--workspace-control-hover, #F4F4F7)',
                          border: '1px solid var(--workspace-border, #E2E2E8)',
                          color: 'var(--workspace-control-ink, #18181B)',
                          fontSize: 11.5,
                          fontWeight: 600,
                          fontFamily:
                            'ui-monospace, SFMono-Regular, Menlo, monospace',
                        }}
                      >
                        <Box size={12} color="var(--workspace-subtle, #52525B)" />/{activeSkill.name}
                        <button
                          type="button"
                          onClick={() => onChangeSkill(null)}
                          style={{ display: 'inline-flex', color: 'var(--workspace-subtle, #71717A)' }}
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
                        transition={ROPPO_SPRING_SNAPPY}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                          padding: '3px 9px',
                          borderRadius: 999,
                          background: 'var(--workspace-control-hover, #F7F7F5)',
                          border: '1px solid var(--workspace-border, #E5E5EB)',
                          color: 'var(--workspace-control-ink, #27272A)',
                          fontSize: 11.5,
                          maxWidth: '100%',
                        }}
                      >
                        {file.previewUrl
                          ? <img src={file.previewUrl} alt="" width={24} height={20} decoding="async" draggable={false}
                              style={{ objectFit: 'contain', borderRadius: 4, flexShrink: 0 }}
                              onError={event => { event.currentTarget.hidden = true; }} />
                          : <FileText size={12} color="var(--workspace-subtle, #6E6E77)" />}
                        <span
                          title={file.name}
                          style={{
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {file.name}
                        </span>
                        <span style={{ whiteSpace: 'nowrap', fontSize: 10.5, color: 'var(--workspace-subtle, #9A9AA3)' }}>
                          {formatBytes(file.sizeBytes)}
                        </span>
                        <button
                          type="button"
                          aria-label={`${t('移除附件')} ${file.name}`}
                          onClick={() => onRemoveAttachment(file.id)}
                          style={{ display: 'inline-flex', color: 'var(--workspace-subtle, #8E8E95)' }}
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

        {live && display && display.items.length > 0 && (
          <PatchDraftBar key={'changes-' + live.selected} conversation={live.selected} items={display.items} raw={expanded}
            toggle={() => {
              setExpandedFor(expanded ? undefined : live.selected);
              textareaRef.current?.focus({ preventScroll: true });
            }}
            onRemove={item => {
              live.composer.removePatch(item.original);
              textareaRef.current?.focus({ preventScroll: true });
            }} />
        )}
        <ChatComposerInput
          inputRef={textareaRef}
          value={compact?.text ?? draft}
          placeholder={placeholder}
          onFocus={() => {
            if (draft.trim()) onListeningChange(true);
          }}
          onBlur={() => {
            onListeningChange(false);
          }}
          onChange={(e) => {
            onDraftChange(compact ? compact.edit(e.target.value) : e.target.value);
            onListeningChange(e.target.value.trim().length > 0);
          }}
          onCopy={copyLinks}
          onCut={copyLinks}
          onPaste={event => {
            const files = Array.from(event.clipboardData.files);
            if (files.length && live) {
              event.preventDefault();
              attachFiles(files);
            }
          }}
          onKeyDown={handleKeyDown}
        />

        {liveText && <div className="chat-live-actions">
          <button type="button" title="Alt + Enter" onClick={() => submitMessage(true)}>{t('排到下一轮')}</button>
          {steering && <button type="button" onClick={() => submitMessage()}>{t('插入当前轮')}</button>}
        </div>}
        <div className="chat-composer-toolbar harness-toolbar">
          {/* Left Controls */}
          <div className="composer-controls">
            <motion.button
              type="button"
              whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F2F2F5)', color: 'var(--workspace-control-ink, #18181B)' }}
              whileTap={{ scale: 0.92 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'plus'
                    ? 'var(--workspace-control-hover, #EFEFF3)'
                    : 'rgba(242, 242, 245, 0)',
                color:
                  paletteOpen && paletteSource === 'plus'
                    ? 'var(--workspace-control-ink, #18181B)'
                    : 'var(--workspace-subtle, #52525B)',
              }}
              transition={ROPPO_SPRING_SNAPPY}
              onClick={() => openTrigger('plus')}
              title={t('对话操作与 / 命令菜单')}
              aria-expanded={paletteOpen && page === 'commands'}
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
                transition={ROPPO_SPRING_SNAPPY}
                style={{ display: 'inline-flex' }}
              >
                <Plus size={17} />
              </motion.span>
            </motion.button>

            {/* Model Selector Pill */}
            <motion.button
              type="button"
              whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F2F2F5)' }}
              whileTap={{ scale: 0.97 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'model'
                    ? 'var(--workspace-control-hover, #EFEFF3)'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={ROPPO_SPRING_SNAPPY}
              aria-expanded={paletteOpen && modelPage}
              aria-label={`${t('模型连接')} · ${modelId}${effort ? ' · ' + effortLabel : ''}`}
              className="composer-model"
              onClick={() => openTrigger('model')}
              title={language === 'en'
                ? `Model connection · ${modelId} (reasoning effort · ${effortLabel})`
                : `模型连接 · ${modelId}（思考强度：${effortLabel}）`}
              style={{
                height: 26,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                fontSize: 12.5,
                fontWeight: 500,
                color: 'var(--workspace-control-ink, #3F3F46)',
                whiteSpace: 'nowrap',
              }}
            >
              <SlidersHorizontal size={13.5} color="var(--workspace-subtle, #71717A)" />
              <span className="composer-model-name">{modelId}</span>
              {effort !== null && (
                <span className="composer-model-effort"
                  style={{
                    fontSize: 10.5,
                    padding: '1px 6px',
                    borderRadius: 999,
                    background: 'var(--workspace-control-hover, #ECECF1)',
                    color: 'var(--workspace-control-ink, #3F3F46)',
                  }}
                >
                  {effortLabel}
                </span>
              )}
            </motion.button>

            {/* Approval Policy Pill */}
            <motion.button
              type="button"
              whileHover={{
                backgroundColor:
                  approvalMode === 'full' ? 'var(--workspace-danger-bg, #FEE2E2)' : 'var(--workspace-control-hover, #F2F2F5)',
              }}
              whileTap={{ scale: 0.97 }}
              onClick={() => openTrigger('permissions')}
              ref={policyTrigger}
              aria-expanded={policyOpen}
              className="composer-policy"
              aria-label={approvalLabel}
              title={approvalTitle}
              style={{
                height: 26,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 5,
                fontSize: 12.5,
                fontWeight: 500,
                color: approvalMode === 'full' ? 'var(--workspace-danger, #C93B3B)' : 'var(--workspace-control-ink, #3F3F46)',
                whiteSpace: 'nowrap',
              }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'permissions'
                    ? approvalMode === 'full'
                      ? 'var(--workspace-danger-bg, #FEE2E2)'
                      : 'var(--workspace-control-hover, #EFEFF3)'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={ROPPO_SPRING_SNAPPY}
            >
              {approvalMode === 'full' ? (
                <ShieldOff size={13.5} color="var(--workspace-danger, #C93B3B)" />
              ) : (
                <Hand size={13.5} color="var(--workspace-subtle, #52525B)" />
              )}
              <span>{approvalLabel}</span>
              {language === 'en' && approvalMode === 'ask' && <span className="composer-policy-short">Ask</span>}
            </motion.button>
          </div>

          {/* Right Controls: UsageRing + Send/Stop Button */}
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: 'var(--workspace-control-hover, #F2F2F5)' }}
              whileTap={{ scale: 0.92 }}
              animate={{
                backgroundColor:
                  paletteOpen && paletteSource === 'context'
                    ? 'var(--workspace-control-hover, #EFEFF3)'
                    : 'rgba(242, 242, 245, 0)',
              }}
              transition={ROPPO_SPRING_SNAPPY}
              onPointerEnter={event => { if (event.pointerType === 'mouse') schedulePreview(true); }}
              onPointerLeave={() => schedulePreview(false)}
              onClick={() => { dismissPreview(); openTrigger('context'); }}
              aria-label={t('上下文用量')}
              aria-expanded={paletteVisible && page === 'context'}
              aria-description={[usagePercentLabel, usageTokensLabel, windowLabel, compactionLabel].filter(Boolean).join(' · ')}
              aria-busy={usage.compaction === 'running'}
              className="context-meter"
              style={{
                minWidth: 27,
                height: 27,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <UsageRing fraction={knownFraction} size={19} />
            </motion.button>

            <ChatComposerSend disabled={!canSend} shortcut={sendShortcut} onSend={() => submitMessage()}
              onStop={isStreaming ? onStopStreaming : undefined} />
          </div>
        </div>
      </div>
    </div>
  );
};

function RunFactsLine({ facts }: { facts: RunFacts }) {
  const { teamTokens: meter, delivery } = facts;
  const parts: string[] = [];
  if (meter) {
    if (meter.spent !== undefined) parts.push('全队已用 ' + meter.spent.toLocaleString() + ' Token');
    if (meter.heldEstimate) parts.push('在途约 ' + meter.heldEstimate.toLocaleString());
    if (meter.incomplete) parts.push('用量缺报');
    else if (meter.remainingEstimate !== undefined) parts.push('预计余量 ' + meter.remainingEstimate.toLocaleString());
    if (meter.remainingSeconds !== undefined) parts.push('剩余 ' + meter.remainingSeconds + ' 秒');
    if (meter.low) parts.push('预算紧张');
  }
  if (delivery) {
    if (delivery.unknown) parts.push('当前版本未知');
    else {
      parts.push(delivery.working ? '当前 ' + delivery.working.slice(0, 10) +
        (delivery.verified ? ' 已通过验证' : ' 未验证') : '暂无工作文件');
      parts.push(delivery.submitted ? '已指定 ' + delivery.submitted.slice(0, 10) : '未指定提交版');
    }
    const last = delivery.lastVerified;
    if (last && !delivery.verified) parts.push('上次通过 ' + last.revision.slice(0, 10) +
      (last.protocol !== delivery.protocol ? '（原协议）' : ''));
  }
  if (!parts.length) return null;
  return <div className="chat-run-facts" title={delivery && [
    delivery.protocol, delivery.working, delivery.lastVerified?.revision, delivery.submitted
  ].filter(Boolean).join(' · ')}>{parts.join(' · ')}</div>;
}
