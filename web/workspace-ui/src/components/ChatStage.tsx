import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useWorkspaceData } from '../live/WorkspaceData';
import { useWorkspaceFile } from '../live/workbench';
import { AnimatePresence, motion } from 'framer-motion';
import {
  Check,
  ClipboardList,
  Copy,
  FileCode2,
  FileDiff,
  FileText,
  FolderOpen,
  PanelLeftOpen,
  PanelRightOpen,
  Quote,
  TerminalSquare,
  X,
} from 'lucide-react';
import { BotProfile, ChatMessageItem, ChoiceOption } from '../data/bots';
import {
  ApprovalMode,
  AttachedFileItem,
  ChatSkillItem,
  ContextUsageSnapshot,
  QuotedMessageRef,
  ReasoningEffort,
  SendShortcutMode,
} from '../data/harness';
import { GrokBotState } from '../engine/grok-player.js';
import { GrokApprovalCard } from './agent/GrokAgentExecutionUnits';
import { BlobMascot, MascotVariant } from './BlobMascot';
import { CompanionPopover } from './CompanionPopover';
import { HarnessComposer } from './HarnessComposer';
import { InlineChoiceCard } from './InlineChoiceCard';
import {
  FileMark,
  InlineLink,
  WorkspaceReference,
} from './preserved/InlineLink';
import { ThinkingActivityCard } from './preserved/ThinkingActivityCard';
import { InspectorTabId } from './RightInspector';
import { GROK_SPRING_SNAPPY } from './ui/GrokPrimitives';

interface ChatStageProps {
  bot: BotProfile;
  title: string;
  mascotVariant: MascotVariant;
  botState: GrokBotState;
  messages: ChatMessageItem[];
  isTyping: boolean;
  onStopStreaming: () => void;
  leftSidebarOpen: boolean;
  onExpandLeftSidebar: () => void;
  inspectorOpen: boolean;
  onToggleInspector: () => void;
  onOpenInspectorTab: (tab: InspectorTabId) => void;
  companionOpen: boolean;
  onToggleCompanion: () => void;
  onCloseCompanion: () => void;
  onToggleRoutine: (botId: string, routineId: string) => void;
  onChangeVariant: (botId: string, variant: MascotVariant) => void;
  onRenameBot: (botId: string, name: string) => void;
  onOpenComputer: () => void;
  // Composer state & actions
  draft: string;
  onDraftChange: (v: string) => void;
  onComposerListeningChange: (listening: boolean) => void;
  backendId: string;
  modelId: string;
  effort: ReasoningEffort | null;
  onChangeModel: (
    backendId: string,
    modelId: string,
    effort: ReasoningEffort | null
  ) => void;
  approvalMode: ApprovalMode;
  onChangeApprovalMode: (mode: ApprovalMode) => void;
  usage: ContextUsageSnapshot;
  activeSkill: ChatSkillItem | null;
  onChangeSkill: (skill: ChatSkillItem | null) => void;
  planMode: boolean;
  onChangePlanMode: (enabled: boolean) => void;
  quotedMessage: QuotedMessageRef | null;
  onChangeQuotedMessage: (ref: QuotedMessageRef | null) => void;
  attachments: AttachedFileItem[];
  onAddAttachments: (files: AttachedFileItem[]) => void;
  onRemoveAttachment: (id: string) => void;
  sendShortcut: SendShortcutMode;
  autoExpandDiff: boolean;
  onSendMessage: (payload: {
    text: string;
    skill: ChatSkillItem | null;
    planMode: boolean;
    quote: QuotedMessageRef | null;
    attachments: AttachedFileItem[];
  }) => void;
  onSelectChoiceOption: (cardId: string, option: ChoiceOption) => void;
  onResetChoiceOption: (cardId: string) => void;
  onResolveApproval?: (
    approvalId: string,
    decision: 'approved' | 'rejected'
  ) => void | Promise<boolean>;
  onConfirmPlan?: (planId: string) => void;
}

const FILE_PREVIEW_SNIPPETS: Record<string, string[]> = {
  'src/listeners/slackSocket.ts': [
    '44 | // Press-on-demand mention filter for #ai开发小分队',
    '45 | export function onChannelEvent(evt: SlackEvent) {',
    '46 |   const isLuongTu = evt.user === "U_LUONGTUEB85";',
    '47 |   const mentionedMe = evt.text.includes("@manager");',
    '48 |   if (isLuongTu && mentionedMe) {',
    '49 |     return runAgentTurn(evt, {',
    '50 |       replyInThread: evt.thread_ts ?? evt.ts,',
    '51 |     });',
    '52 |   }',
    '53 |   return null; // idle: zero background token burn',
    '54 | }',
  ],
  'web/chat/SocketDispatcher.tsx': [
    '18 | export function useSocketMentionWake(channelId: string) {',
    '19 |   return useEventCallback((payload) => {',
    '20 |     if (!payload.mentionsSelf) return;',
    '21 |     wakeWorkerSession(channelId, payload.threadTs);',
    '22 |   });',
    '23 | }',
  ],
  'docs/slack-listen-policy.md': [
    '# #ai开发小分队 按需监听规范',
    '',
    '- 触发对象：Lương Tú (@luongtueb85 / muelsyse)',
    '- 唤醒条件：仅显式包含 @manager 时唤醒单轮上下文',
    '- 回复规范：统一复用原消息 thread_ts，避免污染主频道',
    '- 成本控制：旧全量自动轮询保持已暂停，空闲期 0 Token 消耗',
  ],
  'src/transport/reconnect.ts': [
    '84 | socket.on("pong", () => {',
    '85 |   this.lastPong = Date.now();',
    '86 |   this.backoffAttempt = 0;',
    '87 |   this.emit("healthy");',
    '88 | });',
  ],
};

const STARTER_ACTIONS = [
  {
    label: '了解项目结构',
    prompt: '帮我梳理当前工作区的核心目录结构、关键模块职责和入口文件',
    Icon: FolderOpen,
  },
  {
    label: '定位并修复问题',
    prompt: '检查当前工作区，定位一个可复现的问题并给出修复方案。',
    Icon: TerminalSquare,
  },
  {
    label: '审查未提交改动',
    prompt: '审查当前工作区的未提交文件改动，指出潜在边界条件与风险',
    Icon: FileCode2,
  },
];

function AttachmentLink({ item, style, children }: {
  item: NonNullable<ChatMessageItem['attachments']>[number];
  style: React.CSSProperties;
  children: React.ReactNode;
}) {
  const url = item.previewUrl ?? item.url;
  return url ? <a href={url} style={{ ...style, color: 'inherit', textDecoration: 'none' }}
    target="_blank" rel="noreferrer" title={item.name}>{children}</a>
    : <span style={style}>{children}</span>;
}

function renderRichParagraph(
  text: string,
  openReference: (ref: WorkspaceReference) => void
) {
  const tokenRegex = /(\[[^\]]+\]\([^)]+\)|`[^`]+`|\*\*[^*]+\*\*)/g;
  const parts = text.split(tokenRegex);

  return parts.map((part, idx) => {
    if (part.startsWith('[') && part.endsWith(')')) {
      const m = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (m) {
        return (
          <InlineLink
            key={idx}
            href={m[2]}
            openReference={(ref) => openReference(ref)}
          >
            {m[1]}
          </InlineLink>
        );
      }
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return (
        <strong key={idx} style={{ fontWeight: 600 }}>
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('`') && part.endsWith('`') && part.length > 2) {
      return (
        <span key={idx} className="inline-token">
          {part.slice(1, -1)}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const ChatStage: React.FC<ChatStageProps> = ({
  bot,
  title,
  mascotVariant,
  botState,
  messages,
  isTyping,
  onStopStreaming,
  leftSidebarOpen,
  onExpandLeftSidebar,
  inspectorOpen,
  onToggleInspector,
  onOpenInspectorTab,
  companionOpen,
  onToggleCompanion,
  onCloseCompanion,
  onToggleRoutine,
  onChangeVariant,
  onRenameBot,
  onOpenComputer,
  draft,
  onDraftChange,
  onComposerListeningChange,
  backendId,
  modelId,
  effort,
  onChangeModel,
  approvalMode,
  onChangeApprovalMode,
  usage,
  activeSkill,
  onChangeSkill,
  planMode,
  onChangePlanMode,
  quotedMessage,
  onChangeQuotedMessage,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
  sendShortcut,
  autoExpandDiff,
  onSendMessage,
  onSelectChoiceOption,
  onResetChoiceOption,
  onResolveApproval,
  onConfirmPlan,
}) => {
  const live = useWorkspaceData();
  const scrollRef = useRef<HTMLDivElement>(null);
  const historyAnchor = useRef<{ conversation: string; height: number; top: number }>();
  const following = useRef(true);
  const copyTimerRef = useRef<number | null>(null);
  const [hoveredMsgId, setHoveredMsgId] = useState<string | null>(null);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const [previewRef, setPreviewRef] = useState<WorkspaceReference | null>(null);

  const livePreview = useWorkspaceFile(live?.selected, previewRef?.path);
  const isEmpty = messages.length === 0 && !isTyping;
  const scrollToHistory = () => {
    const element = scrollRef.current;
    if (!live?.canLoadOlder || live.loadingEarlier || !element || element.scrollTop > 45 || historyAnchor.current) return;
    historyAnchor.current = { conversation: bot.id, height: element.scrollHeight, top: element.scrollTop };
    void live.loadOlder().catch(error => live.report(error.message));
  };

  // A live process block already reports the run; the standalone hint would
  // duplicate it.
  const hasRunningProcess = useMemo(
    () => messages.some((m) => m.processActivity?.running),
    [messages]
  );

  useLayoutEffect(() => {
    following.current = true;
    historyAnchor.current = undefined;
    setPreviewRef(null);
  }, [bot.id]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || isEmpty) return;
    const anchor = historyAnchor.current;
    if (anchor?.conversation === bot.id) {
      if (!live?.loadingEarlier) {
        historyAnchor.current = undefined;
        element.scrollTop = anchor.top + element.scrollHeight - anchor.height;
      }
    } else if (following.current) element.scrollTo({ top: element.scrollHeight, behavior: live ? 'instant' : 'smooth' });
  }, [bot.id, messages, isTyping, isEmpty, !!live, live?.loadingEarlier]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    },
    []
  );

  // Only the newest choice card may claim the A / B / C keyboard shortcuts
  const latestUnansweredChoiceId = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const card = messages[i].choiceCard;
      if (card) return card.selectedKey === null ? card.id : null;
    }
    return null;
  }, [messages]);

  const isGroupChat = mascotVariant === 'grassroots-team';

  const referenceCandidates = useMemo<QuotedMessageRef[]>(() => {
    return messages
      .filter((m) => m.paragraphs && m.paragraphs.length > 0)
      .map((m) => ({
        messageId: m.id,
        role: m.role,
        speaker:
          m.role === 'user' ? '你' : m.senderName || title || 'Roppo',
        text: (m.paragraphs ?? [])
          .join(' ')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
      }))
      .reverse();
  }, [messages, title]);

  const composerElement = (
    <HarnessComposer
      placeholder={
        isEmpty
          ? '输入消息...（敲 / 呼出命令与技能菜单）'
          : `给 ${title} 发消息（敲 / 唤起命令与技能）`
      }
      draft={draft}
      onDraftChange={onDraftChange}
      isStreaming={isTyping}
      onStopStreaming={onStopStreaming}
      onListeningChange={onComposerListeningChange}
      backendId={backendId}
      modelId={modelId}
      effort={effort}
      onChangeModel={onChangeModel}
      approvalMode={approvalMode}
      onChangeApprovalMode={onChangeApprovalMode}
      usage={usage}
      onOpenContextDetails={() => onOpenInspectorTab('context')}
      onOpenCommits={() => onOpenInspectorTab('commits')}
      onOpenCheckpoints={() => onOpenInspectorTab('checkpoints')}
      onOpenDiff={() => onOpenInspectorTab('diff')}
      activeSkill={activeSkill}
      onChangeSkill={onChangeSkill}
      planMode={planMode}
      onChangePlanMode={onChangePlanMode}
      quotedMessage={quotedMessage}
      onChangeQuotedMessage={onChangeQuotedMessage}
      attachments={attachments}
      onAddAttachments={onAddAttachments}
      onRemoveAttachment={onRemoveAttachment}
      referenceCandidates={referenceCandidates}
      sendShortcut={sendShortcut}
      onSend={onSendMessage}
    />
  );

  return (
    <main
      style={{
        flex: 1,
        minWidth: 0,
        height: '100%',
        background: '#FFFFFF',
        display: 'flex',
        flexDirection: 'column',
        position: 'relative',
      }}
    >
      {/* Pure Grok Floating Translucent Pill Header (No heavy divider border!) */}
      <div
        style={{
          position: 'absolute',
          top: 12,
          left: 16,
          right: 16,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          pointerEvents: 'none',
          zIndex: 25,
        }}
      >
        {!leftSidebarOpen && (
          <motion.button
            type="button"
            whileHover={{ backgroundColor: '#ECECEF', color: '#18181B' }}
            whileTap={{ scale: 0.92 }}
            onClick={onExpandLeftSidebar}
            title="展开左侧栏"
            style={{
              position: 'absolute',
              left: 0,
              pointerEvents: 'auto',
              width: 30,
              height: 30,
              borderRadius: 999,
              background: '#F4F4F6',
              color: '#52525B',
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <PanelLeftOpen size={14.5} />
          </motion.button>
        )}

        {isGroupChat ? (
          <div
            style={{
              pointerEvents: 'auto',
              maxWidth: 260,
              padding: '6px 16px',
              borderRadius: 12,
              background: 'rgba(245, 245, 247, 0.9)',
              backdropFilter: 'blur(16px)',
              WebkitBackdropFilter: 'blur(16px)',
              border: '1px solid rgba(0, 0, 0, 0.05)',
              boxShadow: '0 2px 10px rgba(0, 0, 0, 0.03)',
              fontSize: 15,
              fontWeight: 600,
              color: '#161618',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
            }}
          >
            {title}
          </div>
        ) : (
          <motion.button
            type="button"
            data-top-roppo-trigger="true"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.96 }}
            onClick={onToggleCompanion}
            title="查看小 Roppo 伴侣详情"
            style={{
              pointerEvents: 'auto',
              display: 'inline-flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            <span
              style={{
                width: 64,
                height: 64,
                borderRadius: 999,
                background: companionOpen ? '#ECECEE' : '#F5F5F7',
                border: '1px solid rgba(0, 0, 0, 0.05)',
                boxShadow: '0 2px 10px rgba(0, 0, 0, 0.03)',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                overflow: 'hidden',
              }}
            >
              {/* 44px keeps the whole mascot box inscribed in the 64px circle,
                  so corner props can never touch the round edge */}
              <BlobMascot variant={mascotVariant} size={44} state={botState} />
            </span>
            <span
              style={{
                marginTop: -9,
                maxWidth: 260,
                padding: '5px 15px',
                borderRadius: 12,
                background: companionOpen ? '#ECECEE' : '#F5F5F7',
                border: '1px solid rgba(0, 0, 0, 0.05)',
                boxShadow: '0 4px 14px rgba(0, 0, 0, 0.06)',
                fontSize: 15,
                fontWeight: 600,
                color: '#161618',
                whiteSpace: 'nowrap',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                position: 'relative',
                zIndex: 1,
              }}
            >
              {title}
            </span>
          </motion.button>
        )}

        {/* Top-Right Inspector Restore Button (only when Right Panel is collapsed) */}
        {!inspectorOpen && (
          <div
            style={{
              position: 'absolute',
              right: 0,
              display: 'flex',
              alignItems: 'center',
              pointerEvents: 'auto',
            }}
          >
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#ECECEF', color: '#18181B' }}
              whileTap={{ scale: 0.92 }}
              onClick={onToggleInspector}
              title="展开右侧工作台"
              style={{
                width: 30,
                height: 30,
                borderRadius: 999,
                background: '#F4F4F6',
                color: '#52525B',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <PanelRightOpen size={14.5} />
            </motion.button>
          </div>
        )}
      </div>

      {/* Top-Pill Anchored Companion Popover (ONLY opens from top Roppo pill!) */}
      <CompanionPopover
        open={companionOpen}
        onClose={onCloseCompanion}
        bot={bot}
        botState={botState}
        onToggleRoutine={onToggleRoutine}
        onChangeVariant={onChangeVariant}
        onRenameBot={onRenameBot}
        onOpenComputer={onOpenComputer}
      />

      {/* Thread body: hero or message stream, then one stable composer slot */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {/* Empty Thread View (Pure Grok Minimalism) */}
        {isEmpty ? (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              padding: '120px 28px 0',
              gap: 20,
            }}
          >
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={GROK_SPRING_SNAPPY}
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 12,
            }}
          >
            <BlobMascot
              variant={mascotVariant}
              size={66}
              state={botState}
              enableClickPoke
            />
            <h1
              style={{
                fontSize: 28,
                fontWeight: 600,
                letterSpacing: '-0.03em',
                color: '#18181B',
                textAlign: 'center',
              }}
            >
              今天想构建什么？
            </h1>

            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'center',
                gap: 8,
                marginTop: 2,
              }}
            >
              {STARTER_ACTIONS.map(({ label, prompt, Icon }) => (
                <motion.button
                  key={label}
                  type="button"
                  whileHover={{
                    y: -1,
                    backgroundColor: '#F4F4F6',
                  }}
                  whileTap={{ scale: 0.97 }}
                  onClick={() =>
                    onSendMessage({
                      text: prompt,
                      skill: activeSkill,
                      planMode,
                      quote: quotedMessage,
                      attachments,
                    })
                  }
                  style={{
                    height: 33,
                    padding: '0 14px',
                    borderRadius: 999,
                    background: '#FFFFFF',
                    border: '1px solid #EAEAEF',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 12.5,
                    fontWeight: 500,
                    color: '#27272A',
                  }}
                >
                  <Icon size={13.5} color="#71717A" />
                  <span>{label}</span>
                </motion.button>
              ))}
            </div>
          </motion.div>
        </div>
      ) : (
        <>
          {/* Message Stream */}
          <div
            ref={scrollRef}
            data-chat-scroll="true"
            onScroll={live ? event => {
              const node = event.currentTarget;
              following.current = node.scrollHeight - node.scrollTop - node.clientHeight < 64;
              if (!following.current) scrollToHistory();
            } : undefined}
            className="clean-scroll"
            style={{
              flex: 1,
              overflowY: 'auto',
              padding: '124px 28px 18px',
            }}
          >
            <div
              style={{
                maxWidth: 800,
                margin: '0 auto',
                display: 'flex',
                flexDirection: 'column',
                gap: 0,
              }}
            >
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                const isHovered = hoveredMsgId === msg.id;

                return (
                  <motion.div
                    key={msg.id}
                    initial={{ opacity: 0, y: 10, scale: 0.985 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    transition={GROK_SPRING_SNAPPY}
                    onMouseEnter={() => setHoveredMsgId(msg.id)}
                    onMouseLeave={() => setHoveredMsgId(null)}
                    style={{
                      marginBottom: 0,
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: isUser ? 'flex-end' : 'flex-start',
                      position: 'relative',
                    }}
                  >
                    {!isUser && msg.senderName && (
                      <div
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          marginBottom: 4,
                          paddingLeft: 2,
                        }}
                      >
                        {msg.senderVariant && (
                          <BlobMascot
                            variant={msg.senderVariant}
                            size={18}
                            state="idle"
                          />
                        )}
                        <span
                          style={{
                            fontSize: 11.5,
                            fontWeight: 600,
                            color: '#6E6E77',
                          }}
                        >
                          {msg.senderName}
                        </span>
                      </div>
                    )}

                    {/* 1. PRESERVED ORIGINAL Thinking + Tool Execution + Web Search */}
                    {msg.processActivity && (
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 648,
                          marginBottom: 0,
                        }}
                      >
                        <ThinkingActivityCard
                          entries={msg.processActivity.entries}
                          running={msg.processActivity.running}
                          elapsedSeconds={msg.processActivity.elapsedSeconds}
                        />
                      </div>
                    )}

                    {/* 2. Agent reply: plain text on the canvas, no bubble */}
                    {(!!msg.paragraphs?.length || !!msg.attachments?.length) && !isUser && (
                      <div className="message assistant-message">
                        <div className="assistant-body">
                          <div className="message-line">
                            <div className="message-stack">
                              {msg.quote && (
                                <blockquote
                                  style={{
                                    fontSize: 13,
                                    lineHeight: 1.5,
                                    maxWidth: 340,
                                  }}
                                >
                                  <div style={{ fontWeight: 600 }}>
                                    引用 · {msg.quote.speaker}
                                  </div>
                                  <div
                                    style={{
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                    }}
                                  >
                                    {msg.quote.text}
                                  </div>
                                </blockquote>
                              )}

                              {msg.attachments && msg.attachments.length > 0 && (
                                <div
                                  style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}
                                >
                                  {msg.attachments.map((att, aIdx) => (
                                    <AttachmentLink
                                      key={att.id ?? aIdx}
                                      item={att}
                                      style={{
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 5,
                                        padding: '2px 8px',
                                        borderRadius: 999,
                                        background: 'var(--c-soft)',
                                        fontSize: 12,
                                      }}
                                    >
                                      <FileText size={11.5} />
                                      {att.name}
                                      <span style={{ opacity: 0.7 }}>
                                        {att.sizeLabel}
                                      </span>
                                    </AttachmentLink>
                                  ))}
                                </div>
                              )}

                              <div className="message-surface">
                                {msg.paragraphs?.map((p, pIdx) => (
                                  <p key={pIdx}>
                                    {renderRichParagraph(p, (ref) =>
                                      setPreviewRef(ref)
                                    )}
                                  </p>
                                ))}
                              </div>
                            </div>
                          </div>

                          <div className="message-actions">
                            <button
                              type="button"
                              className="icon-button"
                              title="复制内容"
                              onClick={() => {
                                navigator.clipboard
                                  ?.writeText((msg.paragraphs ?? []).join('\n'))
                                  .catch(() => {});
                                setCopiedMsgId(msg.id);
                                if (copyTimerRef.current !== null) {
                                  window.clearTimeout(copyTimerRef.current);
                                }
                                copyTimerRef.current = window.setTimeout(() => {
                                  setCopiedMsgId(null);
                                  copyTimerRef.current = null;
                                }, 1600);
                              }}
                            >
                              {copiedMsgId === msg.id ? (
                                <Check size={13} color="#18181B" />
                              ) : (
                                <Copy size={13} />
                              )}
                            </button>
                            <button
                              type="button"
                              className="icon-button"
                              title="引用此消息到输入框"
                              onClick={() =>
                                onChangeQuotedMessage({
                                  messageId: msg.id,
                                  role: msg.role,
                                  speaker: msg.senderName || title,
                                  text: (msg.paragraphs ?? [])
                                    .join(' ')
                                    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
                                })
                              }
                            >
                              <Quote size={13} />
                            </button>
                          </div>
                        </div>
                      </div>
                    )}

                    {/* 2b. User reply keeps its bubble */}
                    {msg.paragraphs && msg.paragraphs.length > 0 && isUser && (
                      <div
                        style={{
                          position: 'relative',
                          maxWidth: '76%',
                          marginBottom: 12,
                          padding: '9px 15px',
                          borderRadius: '19px 19px 6px 19px',
                          background: '#18181B',
                          color: '#FFFFFF',
                          fontSize: 13.6,
                          lineHeight: 1.62,
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 7,
                        }}
                      >
                        {msg.quote && (
                          <div
                            style={{
                              padding: '5px 9px',
                              borderRadius: 9,
                              background: 'rgba(255,255,255,0.12)',
                              borderLeft: '2px solid rgba(255,255,255,0.55)',
                              fontSize: 11.5,
                              opacity: 0.92,
                            }}
                          >
                            <div style={{ fontWeight: 600 }}>
                              引用 · {msg.quote.speaker}
                            </div>
                            <div
                              style={{
                                whiteSpace: 'nowrap',
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                                maxWidth: 340,
                              }}
                            >
                              {msg.quote.text}
                            </div>
                          </div>
                        )}

                        {msg.attachments && msg.attachments.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5 }}>
                            {msg.attachments.map((att, aIdx) => (
                              <AttachmentLink
                                key={att.id ?? aIdx}
                                item={att}
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 5,
                                  padding: '2px 8px',
                                  borderRadius: 999,
                                  background: 'rgba(255,255,255,0.15)',
                                  fontSize: 11.5,
                                }}
                              >
                                <FileText size={11.5} />
                                {att.name}
                                <span style={{ opacity: 0.7 }}>
                                  {att.sizeLabel}
                                </span>
                              </AttachmentLink>
                            ))}
                          </div>
                        )}

                        {msg.paragraphs?.map((p, pIdx) => (
                          <p key={pIdx} style={{ margin: 0 }}>
                            {renderRichParagraph(p, (ref) => setPreviewRef(ref))}
                          </p>
                        ))}

                        {/* Hover Micro-Toolbar: Copy + Quote */}
                        <AnimatePresence>
                          {isHovered && (
                            <motion.div
                              initial={{ opacity: 0, y: 3, scale: 0.95 }}
                              animate={{ opacity: 1, y: 0, scale: 1 }}
                              exit={{ opacity: 0, y: 2, scale: 0.95 }}
                              transition={{ duration: 0.12 }}
                              style={{
                                position: 'absolute',
                                top: -12,
                                left: 8,
                                background: '#FFFFFF',
                                border: '1px solid #E5E5EB',
                                borderRadius: 999,
                                boxShadow: '0 4px 12px rgba(0,0,0,0.08)',
                                padding: '2px 4px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 2,
                                zIndex: 10,
                              }}
                            >
                              <button
                                type="button"
                                title="复制内容"
                                onClick={() => {
                                  navigator.clipboard
                                    ?.writeText((msg.paragraphs ?? []).join('\n'))
                                    .catch(() => {});
                                  setCopiedMsgId(msg.id);
                                  if (copyTimerRef.current !== null) {
                                    window.clearTimeout(copyTimerRef.current);
                                  }
                                  copyTimerRef.current = window.setTimeout(() => {
                                    setCopiedMsgId(null);
                                    copyTimerRef.current = null;
                                  }, 1600);
                                }}
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 999,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: '#52525B',
                                }}
                              >
                                {copiedMsgId === msg.id ? (
                                  <Check size={12} color="#18181B" />
                                ) : (
                                  <Copy size={12} />
                                )}
                              </button>
                              <button
                                type="button"
                                title="引用此消息到输入框"
                                onClick={() =>
                                  onChangeQuotedMessage({
                                    messageId: msg.id,
                                    role: msg.role,
                                    speaker: '你',
                                    text: (msg.paragraphs ?? [])
                                      .join(' ')
                                      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1'),
                                  })
                                }
                                style={{
                                  width: 22,
                                  height: 22,
                                  borderRadius: 999,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  color: '#52525B',
                                }}
                              >
                                <Quote size={12} />
                              </button>
                            </motion.div>
                          )}
                        </AnimatePresence>
                      </div>
                    )}

                    {/* 3. Grok Inline Choice Card */}
                    {msg.choiceCard && (
                      <div style={{ width: '100%', maxWidth: 520, marginBottom: 12 }}>
                        <InlineChoiceCard
                          card={msg.choiceCard}
                          onSelectOption={onSelectChoiceOption}
                          onResetOption={onResetChoiceOption}
                          isLatestUnanswered={
                            msg.choiceCard.id === latestUnansweredChoiceId
                          }
                        />
                      </div>
                    )}

                    {/* 4. Interactive Approval Gate Card */}
                    {msg.approvalCard && (
                      <div style={{ width: '100%', maxWidth: 540, marginBottom: 12 }}>
                        <GrokApprovalCard
                          onceOnly={!!live}
                          title={msg.approvalCard.title}
                          command={msg.approvalCard.command}
                          scope={msg.approvalCard.scope}
                          onDecision={(decision) =>
                            onResolveApproval?.(
                              msg.approvalCard!.id,
                              decision === 'deny' ? 'rejected' : 'approved'
                            )
                          }
                        />
                      </div>
                    )}

                    {/* 5. Pure Grok Monochrome /plan Card */}
                    {msg.planCard && (
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 540,
                          marginBottom: 12,
                          padding: '13px 15px',
                          borderRadius: 16,
                          background: '#FFFFFF',
                          border: '1px solid #EAEAEF',
                          boxShadow: '0 4px 16px rgba(0,0,0,0.04)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 9,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 13,
                              fontWeight: 600,
                              color: '#18181B',
                            }}
                          >
                            <ClipboardList size={14} color="#52525B" />
                            {msg.planCard.title}
                          </span>
                          {msg.planCard.confirmed && (
                            <span
                              style={{
                                fontSize: 11,
                                color: '#3F3F46',
                                background: '#F3F3F6',
                                padding: '2px 8px',
                                borderRadius: 999,
                                fontWeight: 500,
                              }}
                            >
                              已确认执行
                            </span>
                          )}
                        </div>
                        <ol
                          style={{
                            margin: 0,
                            paddingLeft: 18,
                            display: 'flex',
                            flexDirection: 'column',
                            gap: 4,
                            fontSize: 12.75,
                            color: '#3F3F46',
                            lineHeight: 1.55,
                          }}
                        >
                          {msg.planCard.steps.map((s, sIdx) => (
                            <li key={sIdx}>{s}</li>
                          ))}
                        </ol>
                        {!msg.planCard.confirmed && (
                          <div style={{ display: 'flex', gap: 8, marginTop: 2 }}>
                            <motion.button
                              type="button"
                              whileTap={{ scale: 0.96 }}
                              onClick={() => onConfirmPlan?.(msg.planCard!.id)}
                              style={{
                                height: 30,
                                padding: '0 14px',
                                borderRadius: 999,
                                background: '#18181B',
                                color: '#FFFFFF',
                                fontSize: 12,
                                fontWeight: 500,
                              }}
                            >
                              确认并按计划执行
                            </motion.button>
                          </div>
                        )}
                      </div>
                    )}

                    {/* 6. Monochrome Inline File Diff Card */}
                    {msg.diffCard && (
                      <div
                        style={{
                          width: '100%',
                          maxWidth: 620,
                          marginBottom: 12,
                          borderRadius: 14,
                          border: '1px solid #EAEAEF',
                          background: '#FFFFFF',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            padding: '8px 12px',
                            background: '#F7F7F9',
                            borderBottom: '1px solid #ECECF1',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                          }}
                        >
                          <span
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              fontSize: 12,
                              fontWeight: 600,
                              color: '#18181B',
                              fontFamily:
                                'ui-monospace, SFMono-Regular, Menlo, monospace',
                            }}
                          >
                            <FileDiff size={13.5} color="#52525B" />
                            {msg.diffCard.file}
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span style={{ fontSize: 11.5, color: '#059669' }}>
                              +{msg.diffCard.added}
                            </span>
                            <span style={{ fontSize: 11.5, color: '#DC2626' }}>
                              -{msg.diffCard.removed}
                            </span>
                            <button
                              type="button"
                              onClick={() => onOpenInspectorTab('diff')}
                              style={{
                                fontSize: 11,
                                color: '#18181B',
                                background: '#FFFFFF',
                                border: '1px solid #E4E4EA',
                                padding: '1.5px 8px',
                                borderRadius: 999,
                                fontWeight: 500,
                              }}
                            >
                              查看明细
                            </button>
                          </div>
                        </div>

                        {autoExpandDiff && (
                          <div
                            style={{
                              fontFamily:
                                'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontSize: 11.5,
                              lineHeight: 1.6,
                              padding: '6px 0',
                              overflowX: 'auto',
                            }}
                          >
                            {msg.diffCard.lines.map((ln) => (
                              <div
                                key={`${msg.id}-${ln.num}-${ln.kind}`}
                                style={{
                                  padding: '0 12px',
                                  background:
                                    ln.kind === 'add'
                                      ? 'rgba(16,185,129,0.1)'
                                      : ln.kind === 'del'
                                        ? 'rgba(239,68,68,0.09)'
                                        : 'transparent',
                                  color:
                                    ln.kind === 'add'
                                      ? '#065F46'
                                      : ln.kind === 'del'
                                        ? '#991B1B'
                                        : '#3F3F46',
                                  whiteSpace: 'pre',
                                }}
                              >
                                <span
                                  style={{
                                    display: 'inline-block',
                                    width: 24,
                                    color: '#A1A1AA',
                                    userSelect: 'none',
                                  }}
                                >
                                  {ln.num}
                                </span>
                                <span style={{ marginRight: 6 }}>
                                  {ln.kind === 'add'
                                    ? '+'
                                    : ln.kind === 'del'
                                      ? '-'
                                      : ' '}
                                </span>
                                {ln.code}
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </motion.div>
                );
              })}

              {isTyping && !hasRunningProcess && (
                <div className="turn-process" style={{ maxWidth: 648 }}>
                  <span className="process-sheen">正在思考</span>
                </div>
              )}
            </div>
          </div>
        </>
      )}

        {/* One stable composer slot for both branches, so the textarea keeps
            its focus, caret and palette state when the thread fills up */}
        <div
          style={{
            flexShrink: 0,
            padding: isEmpty ? '20px 24px 64px' : '4px 24px 16px',
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <div style={{ width: '100%', maxWidth: isEmpty ? 660 : 'none' }}>
            {composerElement}
          </div>
        </div>
      </div>

      {/* Clickable Preserved File Reference Preview Modal */}
      <AnimatePresence>
        {previewRef && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            onClick={() => setPreviewRef(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 15, 18, 0.25)',
              backdropFilter: 'blur(4px)',
              zIndex: 120,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 20,
            }}
          >
            <motion.div
              initial={{ opacity: 0, scale: 0.96, y: 8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.96, y: 8 }}
              transition={GROK_SPRING_SNAPPY}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: '100%',
                maxWidth: 580,
                background: '#FFFFFF',
                borderRadius: 18,
                border: '1px solid #E4E4EA',
                boxShadow: '0 22px 52px rgba(0,0,0,0.14)',
                overflow: 'hidden',
              }}
            >
              <div
                style={{
                  padding: '12px 16px',
                  borderBottom: '1px solid #F0F0F4',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <FileMark path={previewRef.path} />
                  <strong
                    style={{
                      fontSize: 13,
                      color: '#18181B',
                      fontFamily:
                        'ui-monospace, SFMono-Regular, Menlo, monospace',
                    }}
                  >
                    {previewRef.path}
                  </strong>
                  {previewRef.line && (
                    <span style={{ fontSize: 11.5, color: '#71717A' }}>
                      第 {previewRef.line}
                      {previewRef.endLine ? `–${previewRef.endLine}` : ''} 行
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewRef(null)}
                  style={{ color: '#71717A' }}
                >
                  <X size={15} />
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  padding: '14px 16px',
                  fontSize: 12,
                  lineHeight: 1.65,
                  color: '#27272A',
                  background: '#FAFAFC',
                  overflowX: 'auto',
                  fontFamily:
                    'ui-monospace, SFMono-Regular, Menlo, monospace',
                }}
              >
                {(
                  live ? livePreview?.lines.slice(Math.max(0, (previewRef.line ?? 1) - 4),
                    Math.min((previewRef.endLine ?? previewRef.line ?? 120) + 3, (previewRef.line ?? 1) + 199)) ?? ['正在读取…']
                    : FILE_PREVIEW_SNIPPETS[previewRef.path] ?? [
                    `// ${previewRef.path}`,
                    'export const workspaceRef = "verified";',
                  ]
                ).join('\n')}
              </pre>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </main>
  );
};
