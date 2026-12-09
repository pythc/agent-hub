import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarClock,
  FolderOpen,
  GitFork,
  LayoutGrid,
  Lock,
  Pencil,
  Plug,
  Search,
  Settings,
  Sparkles,
  SquarePen,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import { BotProfile } from '../data/bots';
import { GrokBotState } from '../engine/grok-player.js';
import { BlobMascot } from './BlobMascot';
import { RoppoRequestAvatar } from './RoppoRequestAvatar';
import { SidebarToggle } from './SidebarToggle';
import { SidebarModalKind } from './WorkspaceModals';
import type { RoppoRoom } from '../live/contracts';

interface LeftSidebarProps {
  open: boolean;
  width: number;
  onWidthChange: (width: number) => void;
  onToggle: () => void;
  bots: BotProfile[];
  activeBotId: string;
  rooms: RoppoRoom[];
  activeRoomId: string;
  onSelectRoom: (id: string) => void;
  botStates: Record<string, GrokBotState>;
  requestingConversations: ReadonlySet<string>;
  onSelectBot: (id: string) => void;
  onNewAssistant: () => void;
  onRequestRenameBot: (target: { id: string; title: string }) => void;
  onRequestDeleteBot: (target: { id: string; title: string }) => void;
  onOpenModal: (modal: SidebarModalKind) => void;
  onOpenSettings: () => void;
  onOpenGallery: () => void;
  userName?: string;
}

const MIN_WIDTH = 196;
const MAX_WIDTH = 340;
const DEFAULT_WIDTH = 224;

export const LeftSidebar: React.FC<LeftSidebarProps> = ({
  open,
  width,
  onWidthChange,
  onToggle,
  bots,
  activeBotId,
  rooms,
  activeRoomId,
  onSelectRoom,
  botStates,
  requestingConversations,
  onSelectBot,
  onNewAssistant,
  onRequestRenameBot,
  onRequestDeleteBot,
  onOpenModal,
  onOpenSettings,
  onOpenGallery,
  userName = '灿宇 周',
}) => {
  const [alexHovered, setAlexHovered] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const searchToggle = useRef<HTMLButtonElement>(null);
  const [hoveredBotId, setHoveredBotId] = useState<string | null>(null);
  const [resizing, setResizing] = useState(false);
  const [handleHover, setHandleHover] = useState(false);
  const dragStartRef = useRef<{ x: number; startW: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  const coordinator = bots.find((b) => b.isCoordinator) ?? bots[0];
  const assistantList = bots.filter(
    (b) =>
      !b.isCoordinator &&
      (searchQuery.trim() === '' ||
        b.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.conversationTitle?.toLowerCase().includes(searchQuery.toLowerCase()) ||
        b.preview.toLowerCase().includes(searchQuery.toLowerCase()))
  );

  const isAlexActive = activeBotId === coordinator.id;
  const searchLabel = searchOpen ? '收起搜索' : '搜索助理';
  const closeSearch = () => {
    setSearchQuery('');
    setSearchOpen(false);
    searchToggle.current?.focus({ preventScroll: true });
  };

  useLayoutEffect(() => {
    if (open && searchOpen) searchInput.current?.focus({ preventScroll: true });
  }, [open, searchOpen]);

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const handle = e.currentTarget;
    dragStartRef.current = { x: e.clientX, startW: width };
    setResizing(true);
    // Pointer capture keeps move/up events flowing when the cursor leaves the
    // window, so a drag can never get stuck in the resizing state
    handle.setPointerCapture(e.pointerId);

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const next = Math.min(
        MAX_WIDTH,
        Math.max(
          MIN_WIDTH,
          dragStartRef.current.startW + (ev.clientX - dragStartRef.current.x)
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

  return (
    <>
      <SidebarToggle side="left" open={open} onToggle={onToggle} />
    <AnimatePresence initial={false}>
      {open && (
        <motion.aside
          key="grok-left-sidebar"
          id="workspace-left-sidebar"
          initial={{ width: 0, opacity: 0 }}
          animate={{ width, opacity: 1 }}
          exit={{ width: 0, opacity: 0, pointerEvents: 'none' }}
          transition={
            resizing
              ? { duration: 0 }
              : { type: 'spring', stiffness: 420, damping: 36, mass: 0.85 }
          }
          style={{
            flexShrink: 0,
            height: '100%',
            background: 'var(--bg-sidebar)',
            borderRight: '1px solid var(--border-hairline)',
            display: 'flex',
            flexDirection: 'column',
            position: 'relative',
            zIndex: 30,
            userSelect: 'none',
            overflow: 'visible',
          }}
        >
          <div
            style={{
              width,
              height: '100%',
              display: 'flex',
              flexDirection: 'column',
              overflow: 'hidden',
            }}
          >
            <div className="sidebar-search" data-open={searchOpen}>
              <div className="sidebar-search__field" aria-hidden={!searchOpen}>
                <Search size={13} aria-hidden="true" />
                <input
                  ref={searchInput}
                  id="workspace-assistant-search"
                  type="search"
                  disabled={!searchOpen}
                  aria-label="搜索助理"
                  value={searchQuery}
                  onChange={event => setSearchQuery(event.target.value)}
                  onKeyDown={event => {
                    if (event.key !== 'Escape') return;
                    event.preventDefault();
                    closeSearch();
                  }}
                  placeholder="搜索助理..."
                />
              </div>
              <button
                ref={searchToggle}
                type="button"
                className="sidebar-search__toggle"
                aria-label={searchLabel}
                title={searchLabel}
                aria-expanded={searchOpen}
                aria-controls="workspace-assistant-search"
                onClick={searchOpen ? closeSearch : () => setSearchOpen(true)}
              >
                {searchOpen ? <X size={14} aria-hidden="true" /> : <Search size={14} aria-hidden="true" />}
              </button>
            </div>

            {/* Hero Chief Coordinator ("Roppo") + 新建助理 Pill */}
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                padding: '4px 12px 12px',
                gap: 10,
                position: 'relative',
              }}
            >
              <div
                onMouseEnter={() => setAlexHovered(true)}
                onMouseLeave={() => setAlexHovered(false)}
                style={{ position: 'relative', display: 'inline-flex' }}
              >
                <motion.button
                  type="button"
                  onClick={() => onSelectBot(coordinator.id)}
                  aria-current={isAlexActive ? 'page' : undefined}
                  whileTap={{ scale: 0.96 }}
                  transition={{ duration: 0.16 }}
                  style={{
                    width: 86,
                    padding: '10px 8px 8px',
                    borderRadius: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    gap: 5,
                  }}
                >
                  <RoppoRequestAvatar
                    variant="alex"
                    size={48}
                    state={alexHovered ? 'curious' : botStates[coordinator.id]}
                    requesting={requestingConversations.has(coordinator.id)}
                  />
                  <span
                    style={{
                      fontSize: 12.5,
                      fontWeight: isAlexActive ? 600 : 500,
                      color: '#1C1C1E',
                      lineHeight: 1.2,
                      maxWidth: '100%',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                    title={coordinator.conversationTitle || coordinator.name}
                  >
                    {coordinator.name}
                  </span>
                </motion.button>

                {/* Cross-Pane Floating Popover Bubble */}
                <AnimatePresence>
                  {alexHovered && (
                    <motion.div
                      initial={{ opacity: 0, x: -10, scale: 0.96 }}
                      animate={{ opacity: 1, x: 0, scale: 1 }}
                      exit={{ opacity: 0, x: -6, scale: 0.97 }}
                      transition={{
                        type: 'spring',
                        stiffness: 440,
                        damping: 30,
                        mass: 0.75,
                      }}
                      onClick={() => onSelectBot(coordinator.id)}
                      style={{
                        position: 'fixed',
                        left: width + 10,
                        top: 56,
                        width: 264,
                        background: '#FFFFFF',
                        border: '1px solid rgba(0, 0, 0, 0.085)',
                        borderRadius: 16,
                        padding: '11px 14px 12px',
                        boxShadow: 'var(--shadow-popover)',
                        cursor: 'pointer',
                        zIndex: 80,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          marginBottom: 5,
                        }}
                      >
                        <BlobMascot
                          variant="alex"
                          size={18}
                          state="happy"
                          interactive={false}
                          glanceDirection="up-right"
                        />
                        <span
                          style={{
                            fontSize: 13.5,
                            fontWeight: 600,
                            color: '#141416',
                          }}
                        >
                          {coordinator.name}
                        </span>
                      </div>
                      <p
                        style={{
                          fontSize: 13,
                          lineHeight: 1.48,
                          color: '#525257',
                          display: '-webkit-box',
                          WebkitLineClamp: 2,
                          WebkitBoxOrient: 'vertical',
                          overflow: 'hidden',
                        }}
                      >
                        {coordinator.statusPopoverText}
                      </p>
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>

              {/* 新建助理 (creates a new blank assistant thread) */}
              <motion.button
                type="button"
                whileHover={{
                  y: -0.5,
                  boxShadow: '0 3px 10px rgba(0,0,0,0.055)',
                }}
                whileTap={{ scale: 0.98 }}
                onClick={onNewAssistant}
                style={{
                  width: '100%',
                  height: 34,
                  borderRadius: 999,
                  background: '#FFFFFF',
                  border: '1px solid rgba(0, 0, 0, 0.065)',
                  boxShadow: '0 1px 3px rgba(0, 0, 0, 0.025)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: 6,
                  fontSize: 12.6,
                  fontWeight: 550,
                  color: '#18181B',
                }}
              >
                <SquarePen size={13.5} strokeWidth={1.9} />
                <span>新建助理</span>
              </motion.button>
            </div>

            {/* Unified Assistant List (Each assistant is its own living Roppo conversation thread) */}
            <div
              className="clean-scroll"
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '0 8px 6px',
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
              }}
            >
              {assistantList.map((bot) => {
                const isActive = bot.id === activeBotId;
                const isHovered = hoveredBotId === bot.id;
                const isForked = !!bot.forkedFrom;
                const conversationTitle = bot.conversationTitle || bot.name;
                return (
                  <div
                    key={bot.id}
                    onMouseEnter={() => setHoveredBotId(bot.id)}
                    onMouseLeave={() => setHoveredBotId(null)}
                    style={{
                      position: 'relative',
                      borderRadius: 14,
                      display: 'flex',
                      alignItems: 'center',
                    }}
                  >
                    {isActive && (
                      <motion.div
                        layoutId="sidebar-active-bot-pill"
                        transition={{
                          type: 'spring',
                          stiffness: 460,
                          damping: 35,
                          mass: 0.8,
                        }}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: 14,
                          background: 'var(--bg-sidebar-active)',
                          zIndex: 0,
                        }}
                      />
                    )}

                    <motion.button
                      type="button"
                      onClick={() => onSelectBot(bot.id)}
                      whileTap={{ scale: 0.985 }}
                      style={{
                        position: 'relative',
                        zIndex: 1,
                        flex: 1,
                        minWidth: 0,
                        padding: '9px 10px',
                        borderRadius: 14,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        textAlign: 'left',
                      }}
                    >
                      <div style={{ flexShrink: 0 }}>
                        <RoppoRequestAvatar
                          variant={bot.variant}
                          size={33}
                          state={botStates[bot.id]}
                          requesting={requestingConversations.has(bot.id)}
                        />
                      </div>

                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: isActive ? 600 : 500,
                            color: '#161618',
                            lineHeight: 1.3,
                            display: 'flex',
                            alignItems: 'center',
                            gap: 4,
                          }}
                        >
                          {isForked && (
                            <GitFork
                              aria-label="检查点分叉"
                              size={11}
                              color="#71717A"
                              style={{ flexShrink: 0 }}
                            />
                          )}
                          <span
                            title={conversationTitle}
                            style={{
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {bot.name}
                          </span>
                        </div>
                        <div
                          title={bot.preview || undefined}
                          style={{
                            fontSize: 11.6,
                            color: isActive ? '#636368' : '#85858B',
                            whiteSpace: 'nowrap',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            marginTop: 2,
                            lineHeight: 1.3,
                          }}
                        >
                          {bot.preview}
                        </div>
                      </div>
                    </motion.button>

                    {isHovered && (
                      <motion.div
                        initial={{ opacity: 0, x: 4 }}
                        animate={{ opacity: 1, x: 0 }}
                        transition={{ duration: 0.12 }}
                        style={{
                          position: 'relative',
                          zIndex: 2,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 1,
                          paddingRight: 6,
                          flexShrink: 0,
                        }}
                      >
                        <button
                          type="button"
                          title={`重命名会话 ${conversationTitle}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestRenameBot({ id: bot.id, title: conversationTitle });
                          }}
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 7,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#6E6E76',
                          }}
                        >
                          <Pencil size={11.5} />
                        </button>
                        <button
                          type="button"
                          title={`删除会话 ${conversationTitle}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestDeleteBot({ id: bot.id, title: conversationTitle });
                          }}
                          style={{
                            width: 22,
                            height: 22,
                            borderRadius: 7,
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            color: '#B91C1C',
                          }}
                        >
                          <Trash2 size={11.5} />
                        </button>
                      </motion.div>
                    )}
                  </div>
                );
              })}
              {!!rooms.length && <nav className="roppo-room-links" aria-label="Roppo 群聊与私信">
                {rooms.filter(room => room.title.toLowerCase().includes(searchQuery.trim().toLowerCase())).map(room => {
                  const Icon = room.kind === 'group' ? UsersRound : Lock;
                  return <button key={room.id} type="button" className="roppo-room-link"
                    aria-current={activeRoomId === room.id ? 'page' : undefined}
                    aria-label={(room.kind === 'group' ? '群聊 ' : '私信 ') + room.title} onClick={() => onSelectRoom(room.id)}>
                    <Icon size={14} aria-hidden="true" /><span>{room.title}</span>
                  </button>;
                })}
              </nav>}

              {assistantList.length === 0 && (
                <div
                  style={{
                    padding: '18px 8px',
                    textAlign: 'center',
                    fontSize: 12,
                    color: '#8E8E95',
                  }}
                >
                  未找到匹配的助理
                </div>
              )}
            </div>

            {/* Whisper-quiet Grok Monochrome Workspace Tools Dock */}
            <div
              style={{
                padding: '6px 10px 4px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                borderTop: '1px solid rgba(0, 0, 0, 0.045)',
              }}
            >
              {(
                [
                  { id: 'projects', title: '打开已有项目', Icon: FolderOpen },
                  { id: 'schedules', title: '定时任务', Icon: CalendarClock },
                  { id: 'skills', title: '技能与模板', Icon: Sparkles },
                  { id: 'connectors', title: '连接与工具', Icon: Plug },
                ] as const
              ).map(({ id, title, Icon }) => (
                <motion.button
                  key={id}
                  type="button"
                  whileHover={{
                    scale: 1.08,
                    backgroundColor: '#E9E9EC',
                    color: '#18181B',
                  }}
                  whileTap={{ scale: 0.92 }}
                  onClick={() => onOpenModal(id)}
                  title={title}
                  style={{
                    width: 32,
                    height: 28,
                    borderRadius: 9,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: '#6E6E76',
                  }}
                >
                  <Icon size={14.5} strokeWidth={1.85} />
                </motion.button>
              ))}
              <motion.a
                href="/configure#general"
                target="_blank"
                rel="noopener"
                title="通用设置"
                aria-label="通用设置"
                onClick={onOpenSettings}
                whileHover={{ scale: 1.08, backgroundColor: '#E9E9EC', color: '#18181B' }}
                whileTap={{ scale: 0.92 }}
                style={{ width: 32, height: 28, borderRadius: 9, display: 'inline-grid', placeItems: 'center', color: '#6E6E76' }}
              >
                <Settings size={14.5} strokeWidth={1.85} aria-hidden="true" />
              </motion.a>
              <motion.button
                type="button"
                whileHover={{
                  scale: 1.08,
                  backgroundColor: '#E9E9EC',
                  color: '#18181B',
                }}
                whileTap={{ scale: 0.92 }}
                onClick={onOpenGallery}
                title="元素总览"
                style={{
                  width: 32,
                  height: 28,
                  borderRadius: 9,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#6E6E76',
                }}
              >
                <LayoutGrid size={14.5} strokeWidth={1.85} />
              </motion.button>
            </div>

            {/* Bottom User Profile */}
            <div
              style={{
                padding: '6px 12px 12px',
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <div
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  overflow: 'hidden',
                  background: 'linear-gradient(135deg, #d7cec2 0%, #7d6d5c 100%)',
                  border: '1px solid rgba(0,0,0,0.08)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                <svg viewBox="0 0 36 36" width={26} height={26}>
                  <rect width="36" height="36" fill="#cfc5b9" />
                  <circle cx="11" cy="11" r="9" fill="#b7aa9b" opacity="0.6" />
                  <circle cx="18" cy="14" r="6.2" fill="#3a322c" />
                  <path d="M7 34 C9 23, 27 23, 29 34" fill="#2c2623" />
                </svg>
              </div>
              <span style={{ fontSize: 12.5, fontWeight: 500, color: '#1E1E20' }}>
                {userName}
              </span>
            </div>
          </div>

          {/* Right-Edge Draggable Resize Splitter */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="拖动调整左侧栏宽度"
            title="拖动调整宽度，双击恢复默认"
            onPointerDown={startResize}
            onDoubleClick={() => onWidthChange(DEFAULT_WIDTH)}
            onMouseEnter={() => setHandleHover(true)}
            onMouseLeave={() => setHandleHover(false)}
            style={{
              position: 'absolute',
              top: 0,
              right: -4,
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
                transition: 'width 120ms ease, height 160ms ease, background 120ms ease',
              }}
            />
          </div>
        </motion.aside>
      )}
    </AnimatePresence>
    </>
  );
};
