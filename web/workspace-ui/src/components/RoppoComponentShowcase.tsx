import React, { useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUpDown,
  Bell,
  Bookmark,
  Command,
  Heart,
  KeyRound,
  LayoutGrid,
  MoreHorizontal,
  PanelRight,
  Plus,
  Search,
  Send,
  Share2,
  Sparkles,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { ChoiceOption, InlineChoiceCardData } from '../data/bots';
import { RoppoBotState } from '../engine/roppo-player.js';
import { BlobMascot, MascotVariant } from './BlobMascot';
import { InlineChoiceCard } from './InlineChoiceCard';
import {
  CommandEntry,
  RoppoCommandPalette,
  RoppoHoverCard,
  RoppoModal,
  RoppoToastItem,
  RoppoToastViewport,
} from './ui/RoppoOverlays';
import {
  ROPPO_SPRING_GLIDE,
  ROPPO_SPRING_SNAPPY,
  RoppoAccordion,
  RoppoBadge,
  RoppoButton,
  RoppoCheckbox,
  RoppoInput,
  RoppoRadioCards,
  RoppoSegmented,
  RoppoSelect,
  RoppoSlider,
  RoppoSwitch,
  HoldConfirmButton,
  MorphActionButton,
  CopyPillButton,
  RollingStepper,
  TagTokenInput,
} from './ui/RoppoPrimitives';

interface RoppoComponentShowcaseProps {
  onSwitchToWorkspace: () => void;
  onSwitchToAgentKit?: () => void;
  slowMotion: boolean;
  onToggleSlowMotion: () => void;
}

interface CategoryMeta {
  id: string;
  label: string;
  subtitle: string;
}

const CATEGORIES: CategoryMeta[] = [
  { id: 'buttons', label: '按钮与点按反馈', subtitle: 'Buttons & Press Physics' },
  { id: 'inputs', label: '输入与令牌胶囊', subtitle: 'Inputs, Tokens & Stepper' },
  { id: 'controls', label: '开关、勾选与滑块', subtitle: 'Switches, Checks & Sliders' },
  { id: 'navigation', label: '导航、分段与步骤', subtitle: 'Tabs, Pills & Stepper' },
  { id: 'menus', label: '下拉、气泡与菜单', subtitle: 'Select, Popover & Menu' },
  { id: 'dialogs', label: '弹窗、抽屉与命令台', subtitle: 'Modal, Drawer & ⌘K' },
  { id: 'feedback', label: '堆叠通知与加载态', subtitle: 'Stacked Toasts & Loaders' },
  { id: 'data', label: '决策卡、折叠与表格', subtitle: 'Choice Card, Accordion & Table' },
  { id: 'avatars', label: '3D 角色与状态图鉴', subtitle: '3D Mascots & Morph States' },
];

const SectionCard: React.FC<{
  title: string;
  hint?: string;
  children: React.ReactNode;
  fullWidth?: boolean;
}> = ({ title, hint, children, fullWidth = false }) => (
  <div
    style={{
      gridColumn: fullWidth ? '1 / -1' : undefined,
      background: '#FFFFFF',
      border: '1px solid #ECECEF',
      borderRadius: 20,
      padding: '18px 20px 20px',
      display: 'flex',
      flexDirection: 'column',
      gap: 14,
      boxShadow: '0 1px 4px rgba(0, 0, 0, 0.015)',
    }}
  >
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        justifyContent: 'space-between',
        gap: 10,
      }}
    >
      <span style={{ fontSize: 13.5, fontWeight: 600, color: '#161618' }}>
        {title}
      </span>
      {hint && (
        <span
          style={{
            fontSize: 11.3,
            color: '#9A9AA2',
            fontFamily: 'SF Mono, ui-monospace, monospace',
          }}
        >
          {hint}
        </span>
      )}
    </div>
    <div>{children}</div>
  </div>
);

const SectionHeader: React.FC<{
  id: string;
  index: string;
  title: string;
  description: string;
}> = ({ id, index, title, description }) => (
  <div
    id={`sec-${id}`}
    style={{
      paddingTop: 10,
      marginBottom: 14,
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
    }}
  >
    <div
      style={{
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: '0.06em',
        color: '#9A9AA2',
        fontFamily: 'SF Mono, ui-monospace, monospace',
      }}
    >
      {index}
    </div>
    <h2
      style={{
        fontSize: 19,
        fontWeight: 650,
        color: '#141416',
        letterSpacing: '-0.02em',
      }}
    >
      {title}
    </h2>
    <p style={{ fontSize: 13, color: '#6E6E77', lineHeight: 1.5 }}>
      {description}
    </p>
  </div>
);

export const RoppoComponentShowcase: React.FC<RoppoComponentShowcaseProps> = ({
  onSwitchToWorkspace,
  onSwitchToAgentKit,
  slowMotion,
  onToggleSlowMotion,
}) => {
  const [activeCategory, setActiveCategory] = useState<string>('buttons');
  const [navSearch, setNavSearch] = useState('');
  const mainScrollRef = useRef<HTMLDivElement>(null);

  // Interactive demo states
  const [bookmarked, setBookmarked] = useState(false);
  const [liked, setLiked] = useState(true);
  const [textVal, setTextVal] = useState('Listen to #ai开发小分队');
  const [searchVal, setSearchVal] = useState('');
  const [secretVal, setSecretVal] = useState('xai-roppo-live-98f2a4c');
  const [tokenTags, setTokenTags] = useState<string[]>([
    '#ai开发小分队',
    '@manager',
    '@luongtueb85',
  ]);
  const [speedMultiplier, setSpeedMultiplier] = useState(1.0);
  const [maxConcurrency, setMaxConcurrency] = useState(4);

  // Switches, checks, radios, sliders
  const [swWake, setSwWake] = useState(true);
  const [swSandbox, setSwSandbox] = useState(true);
  const [swAutoListen, setSwAutoListen] = useState(false);
  const [chk1, setChk1] = useState(true);
  const [chk2, setChk2] = useState(false);
  const [chk3, setChk3] = useState(true);
  const [radioMode, setRadioMode] = useState('mention');
  const [sliderTemp, setSliderTemp] = useState(35);
  const [sliderBudget, setSliderBudget] = useState(80);

  // Navigation & Tabs
  const [floatingTab, setFloatingTab] = useState('activity');
  const [trackTab, setTrackTab] = useState('on-demand');
  const [underlineTab, setUnderlineTab] = useState('overview');
  const [activeStep, setActiveStep] = useState(1);
  const [filterChips, setFilterChips] = useState<string[]>(['Slack', '运行中']);

  // Select, Context Menu, Modals, Drawer, Command Palette, Toasts
  const [voiceVal, setVoiceVal] = useState('liora-1.0');
  const [modelVal, setModelVal] = useState('roppo-4-fast');
  const [contextMenuOpen, setContextMenuOpen] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [cmdOpen, setCmdOpen] = useState(false);
  const [toasts, setToasts] = useState<RoppoToastItem[]>([
    {
      id: 'welcome-toast',
      tone: 'bot',
      botVariant: 'alex',
      title: 'Roppo Bot 基础组件库已就绪',
      description: '按 ⌘K 唤起全局命令台，悬停通知堆叠可展开',
    },
  ]);

  // Progress & Procedural Loaders
  const [progressVal, setProgressVal] = useState(68);
  const [matrixState, setMatrixState] = useState<RoppoBotState>('working');

  // Inline Choice Card demo
  const [demoChoiceCard, setDemoChoiceCard] = useState<InlineChoiceCardData>({
    id: 'kit-choice-card',
    question: '当子 Bot 需要高权限文件写入时，默认采用哪种交互？',
    selectedKey: null,
    options: [
      {
        key: 'A',
        label: '在对话流内生成轻量确认卡（选定即折叠）',
        followUpBubbles: [],
      },
      {
        key: 'B',
        label: '仅首次询问，后续同目录自动放行',
        followUpBubbles: [],
      },
      {
        key: 'C',
        label: '转交主理人 Alex 按安全规则自动审批',
        followUpBubbles: [],
      },
    ],
  });

  // Sortable Data Table demo
  const [sortAsc, setSortAsc] = useState(false);
  const [rosterRows, setRosterRows] = useState([
    {
      id: 'r1',
      name: 'Slack 经理',
      variant: 'slack-manager' as MascotVariant,
      channel: '#ai开发小分队',
      tokens: 140,
      active: true,
    },
    {
      id: 'r2',
      name: 'Harness 审核',
      variant: 'harness-audit' as MascotVariant,
      channel: 'github/issues (32)',
      tokens: 420,
      active: true,
    },
    {
      id: 'r3',
      name: 'X 情报',
      variant: 'x-intel' as MascotVariant,
      channel: '42 AI Builders',
      tokens: 285,
      active: true,
    },
    {
      id: 'r4',
      name: 'X 运营',
      variant: 'x-ops' as MascotVariant,
      channel: 'Draft Studio',
      tokens: 0,
      active: false,
    },
  ]);

  const sortedRows = useMemo(() => {
    return [...rosterRows].sort((a, b) =>
      sortAsc ? a.tokens - b.tokens : b.tokens - a.tokens
    );
  }, [rosterRows, sortAsc]);

  const pushToast = (item: Omit<RoppoToastItem, 'id'>) => {
    const id = `t-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev, { ...item, id }]);
  };

  const dismissToast = (id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  };

  // Global Cmd+K / Ctrl+K listener
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const scrollToSection = (id: string) => {
    setActiveCategory(id);
    const el = document.getElementById(`sec-${id}`);
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const commands: CommandEntry[] = useMemo(
    () => [
      {
        id: 'c-ws',
        group: '视图',
        label: '切换到 Roppo Bot 三栏聊天工作台',
        shortcut: '⌘1',
        botVariant: 'slack-manager',
        onSelect: onSwitchToWorkspace,
      },
      ...CATEGORIES.map((c, idx) => ({
        id: `c-${c.id}`,
        group: '组件分类',
        label: `跳转：${c.label}`,
        shortcut: `0${idx + 1}`,
        onSelect: () => scrollToSection(c.id),
      })),
      {
        id: 'c-slow',
        group: '物理调试',
        label: slowMotion ? '关闭 0.35× 慢动作模式' : '开启 0.35× 慢动作观察弹簧',
        shortcut: '⌘M',
        botVariant: 'alex',
        onSelect: onToggleSlowMotion,
      },
    ],
    [onSwitchToWorkspace, onToggleSlowMotion, slowMotion]
  );

  const visibleCategories = CATEGORIES.filter(
    (c) =>
      !navSearch.trim() ||
      c.label.toLowerCase().includes(navSearch.toLowerCase()) ||
      c.subtitle.toLowerCase().includes(navSearch.toLowerCase())
  );

  const allChecked = chk1 && chk2 && chk3;
  const someChecked = (chk1 || chk2 || chk3) && !allChecked;

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        display: 'flex',
        background: '#FFFFFF',
        overflow: 'hidden',
        position: 'relative',
      }}
    >
      {/* Left Roppo-Styled Component Navigation Sidebar */}
      <aside
        style={{
          width: 228,
          flexShrink: 0,
          height: '100%',
          background: 'var(--bg-sidebar)',
          borderRight: '1px solid var(--border-hairline)',
          display: 'flex',
          flexDirection: 'column',
          userSelect: 'none',
          zIndex: 25,
        }}
      >
        {/* Top Mode Switcher: Agent 组件 | 基础 UI | 工作台 */}
        <div
          style={{
            padding: '12px 10px 8px',
            display: 'flex',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              width: '100%',
              padding: 3,
              borderRadius: 999,
              background: '#EAEAEF',
              display: 'grid',
              gridTemplateColumns: '1.15fr 1fr 1fr',
              gap: 2,
            }}
          >
            <motion.button
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={onSwitchToAgentKit}
              style={{
                padding: '5px 0',
                borderRadius: 999,
                fontSize: 11.8,
                fontWeight: 500,
                color: '#63636B',
              }}
            >
              Agent 组件
            </motion.button>
            <button
              type="button"
              style={{
                position: 'relative',
                padding: '5px 0',
                borderRadius: 999,
                fontSize: 11.8,
                fontWeight: 600,
                color: '#161618',
                background: '#FFFFFF',
                boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
              }}
            >
              基础 UI
            </button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.96 }}
              onClick={onSwitchToWorkspace}
              style={{
                padding: '5px 0',
                borderRadius: 999,
                fontSize: 11.8,
                fontWeight: 500,
                color: '#63636B',
              }}
            >
              工作台
            </motion.button>
          </div>
        </div>

        {/* Living 3D Mascot Header (tracks nearby mouse!) */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '6px 12px 12px',
          }}
        >
          <BlobMascot
            variant="alex"
            size={46}
            showStarBadge
            starBgColor="#F7F7F7"
            slowMotion={slowMotion}
            enableClickPoke
          />
          <span
            style={{
              marginTop: 6,
              fontSize: 13,
              fontWeight: 600,
              color: '#161618',
            }}
          >
            Roppo UI Primitives
          </span>
          <span style={{ fontSize: 11.2, color: '#8E8E96', marginTop: 1 }}>
            克制中性色 · 弹簧微物理
          </span>
        </div>

        {/* Category Filter Input */}
        <div style={{ padding: '0 10px 8px' }}>
          <div
            style={{
              height: 31,
              borderRadius: 999,
              background: '#EFEFF2',
              padding: '0 10px',
              display: 'flex',
              alignItems: 'center',
              gap: 6,
            }}
          >
            <Search size={12.5} color="#8E8E96" />
            <input
              value={navSearch}
              onChange={(e) => setNavSearch(e.target.value)}
              placeholder="筛选组件分类..."
              style={{
                flex: 1,
                fontSize: 12,
                color: '#18181B',
              }}
            />
            {navSearch && (
              <button onClick={() => setNavSearch('')} style={{ color: '#8E8E96' }}>
                <X size={11.5} />
              </button>
            )}
          </div>
        </div>

        {/* Category List with Shared Sliding Highlight Pill */}
        <div
          className="clean-scroll"
          style={{
            flex: 1,
            overflowY: 'auto',
            padding: '2px 8px',
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {visibleCategories.map((cat) => {
            const active = activeCategory === cat.id;
            return (
              <motion.button
                key={cat.id}
                type="button"
                whileTap={{ scale: 0.985 }}
                onClick={() => scrollToSection(cat.id)}
                style={{
                  position: 'relative',
                  width: '100%',
                  padding: '8px 11px',
                  borderRadius: 13,
                  textAlign: 'left',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 1.5,
                }}
              >
                {active && (
                  <motion.span
                    layoutId="uikit-sidebar-pill"
                    transition={ROPPO_SPRING_GLIDE}
                    style={{
                      position: 'absolute',
                      inset: 0,
                      borderRadius: 13,
                      background: 'var(--bg-sidebar-active)',
                      zIndex: 0,
                    }}
                  />
                )}
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    fontSize: 12.8,
                    fontWeight: active ? 600 : 500,
                    color: '#161618',
                  }}
                >
                  {cat.label}
                </span>
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    fontSize: 10.8,
                    color: active ? '#63636B' : '#94949C',
                  }}
                >
                  {cat.subtitle}
                </span>
              </motion.button>
            );
          })}
        </div>

        {/* Footer: User + 0.35x Slow-Motion Physics Inspector */}
        <div
          style={{
            padding: '10px 12px 12px',
            borderTop: '1px solid #ECECEF',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontSize: 12, color: '#55555E', fontWeight: 500 }}>
            慢动作拆解物理
          </span>
          <motion.button
            whileHover={{ scale: 1.05 }}
            whileTap={{ scale: 0.92 }}
            onClick={onToggleSlowMotion}
            style={{
              height: 26,
              padding: '0 9px',
              borderRadius: 999,
              background: slowMotion ? '#18181B' : '#EAEAEF',
              color: slowMotion ? '#FFFFFF' : '#3A3A42',
              fontSize: 11.2,
              fontWeight: 600,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
            }}
          >
            <LayoutGrid size={12.5} />
            <span>{slowMotion ? '0.35× 开启中' : '1.0× 正常'}</span>
          </motion.button>
        </div>
      </aside>

      {/* Main White Interactive Showcase Canvas */}
      <main
        style={{
          flex: 1,
          minWidth: 0,
          height: '100%',
          position: 'relative',
          display: 'flex',
          flexDirection: 'column',
          background: '#FFFFFF',
        }}
      >
        {/* Top Scroll Fade Mask */}
        <div
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            right: 0,
            height: 58,
            background:
              'linear-gradient(180deg, rgba(255,255,255,0.96) 0%, rgba(255,255,255,0.75) 55%, rgba(255,255,255,0) 100%)',
            pointerEvents: 'none',
            zIndex: 15,
          }}
        />

        {/* Floating Frosted Glass Header Pill */}
        <div
          style={{
            position: 'absolute',
            top: 12,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 20,
          }}
        >
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 8,
              padding: '6px 15px 6px 10px',
              borderRadius: 999,
              background: 'var(--bg-pill)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              border: '1px solid rgba(0, 0, 0, 0.04)',
            }}
          >
            <BlobMascot
              variant="slack-manager"
              size={18}
              state="working"
              slowMotion={slowMotion}
            />
            <span style={{ fontSize: 12.8, fontWeight: 600, color: '#161618' }}>
              Roppo Bot Design System
            </span>
          </div>
        </div>

        {/* Top-Right Floating Quick Actions (`⌘K` & Back to Chat Workspace) */}
        <div
          style={{
            position: 'absolute',
            top: 12,
            right: 18,
            zIndex: 20,
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <motion.button
            whileHover={{ scale: 1.03, backgroundColor: '#EAEAEF' }}
            whileTap={{ scale: 0.95 }}
            onClick={() => setCmdOpen(true)}
            style={{
              height: 30,
              padding: '0 12px',
              borderRadius: 999,
              background: 'var(--bg-pill)',
              backdropFilter: 'blur(12px)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 12.2,
              fontWeight: 500,
              color: '#26262B',
            }}
          >
            <Command size={12.5} />
            <span>命令台</span>
            <kbd
              style={{
                fontSize: 10.5,
                color: '#787880',
                fontFamily: 'SF Mono, ui-monospace, monospace',
              }}
            >
              ⌘K
            </kbd>
          </motion.button>

          <motion.button
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.95 }}
            onClick={onSwitchToWorkspace}
            style={{
              height: 30,
              padding: '0 13px',
              borderRadius: 999,
              background: '#18181B',
              color: '#FFFFFF',
              fontSize: 12.2,
              fontWeight: 500,
            }}
          >
            返回聊天工作台
          </motion.button>
        </div>

        {/* Scrollable Component Gallery */}
        <div
          ref={mainScrollRef}
          className="clean-scroll"
          style={{
            flex: 1,
            overflowY: 'auto',
            width: '100%',
          }}
        >
          <div
            style={{
              maxWidth: 940,
              margin: '0 auto',
              padding: '64px 36px 120px',
              display: 'flex',
              flexDirection: 'column',
              gap: 44,
            }}
          >
            {/* ==================== 01. BUTTONS ==================== */}
            <section>
              <SectionHeader
                id="buttons"
                index="01 / BUTTONS & TACTILE FEEDBACK"
                title="按钮与点按反馈"
                description="全胶囊圆角（999px）、零多余描边，按下瞬间 0.955× 快速压缩确认，松手由临界阻尼弹簧（stiffness 520）回弹。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="基础层级与圆形图标钮" hint="scale 0.96 · spring 520/30">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 9,
                    }}
                  >
                    <RoppoButton
                      variant="primary"
                      icon={<Send size={13.5} />}
                      onClick={() =>
                        pushToast({
                          tone: 'default',
                          title: '已向 Slack 经理派发指令',
                        })
                      }
                    >
                      主操作胶囊
                    </RoppoButton>
                    <RoppoButton variant="secondary">次级灰底</RoppoButton>
                    <RoppoButton variant="outline">极细描边</RoppoButton>
                    <RoppoButton variant="ghost">无框幽灵</RoppoButton>
                    <RoppoButton variant="danger" icon={<Trash2 size={13.5} />}>
                      危险操作
                    </RoppoButton>
                  </div>

                  <div
                    style={{
                      marginTop: 12,
                      paddingTop: 12,
                      borderTop: '1px solid #F2F2F5',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 8,
                    }}
                  >
                    <RoppoButton
                      variant="secondary"
                      size="icon"
                      title="新建"
                      icon={<Plus size={15} />}
                    />
                    <RoppoButton
                      variant="outline"
                      size="icon"
                      title="分享"
                      icon={<Share2 size={14} />}
                    />
                    <motion.button
                      whileHover={{ scale: 1.07 }}
                      whileTap={{ scale: 0.86 }}
                      transition={ROPPO_SPRING_SNAPPY}
                      onClick={() => setBookmarked((b) => !b)}
                      style={{
                        height: 32,
                        padding: '0 12px',
                        borderRadius: 999,
                        background: bookmarked ? '#18181B' : '#F3F3F5',
                        color: bookmarked ? '#FFFFFF' : '#3A3A42',
                        fontSize: 12.3,
                        fontWeight: 500,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 5,
                      }}
                    >
                      <Bookmark
                        size={13}
                        fill={bookmarked ? '#FFFFFF' : 'none'}
                      />
                      <span>{bookmarked ? '已置顶' : '置顶会话'}</span>
                    </motion.button>

                    <motion.button
                      whileHover={{ scale: 1.07 }}
                      whileTap={{ scale: 0.84 }}
                      transition={ROPPO_SPRING_SNAPPY}
                      onClick={() => setLiked((v) => !v)}
                      style={{
                        width: 32,
                        height: 32,
                        borderRadius: 999,
                        background: liked ? '#FFF1F2' : '#F3F3F5',
                        color: liked ? '#FA3348' : '#63636B',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Heart size={14} fill={liked ? '#FA3348' : 'none'} />
                    </motion.button>
                  </div>
                </SectionCard>

                <SectionCard title="状态形变与长按防误触反馈" hint="layout morph · hold sweep">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 10,
                    }}
                  >
                    <MorphActionButton
                      onComplete={() =>
                        pushToast({
                          tone: 'success',
                          title: '监听规则已同步至沙盒',
                          description: '空闲 0 Token 消耗模式已激活',
                        })
                      }
                    />
                    <CopyPillButton />
                    <HoldConfirmButton
                      onConfirm={() =>
                        pushToast({
                          tone: 'danger',
                          title: '云端沙盒已完成快照重置',
                        })
                      }
                    />
                  </div>
                  <p
                    style={{
                      marginTop: 12,
                      fontSize: 12,
                      color: '#8E8E96',
                      lineHeight: 1.5,
                    }}
                  >
                    提示：点击黑底按钮观察宽度自适应与三点波浪加载；按住红底按钮体验线性进度遮罩与中途松手回弹。
                  </p>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 02. INPUTS ==================== */}
            <section>
              <SectionHeader
                id="inputs"
                index="02 / INPUTS, TOKENS & ROLLING STEPPER"
                title="输入与令牌胶囊"
                description="聚焦时褪去蓝光，改用克制的墨黑描边 + 3.5px 低透明中性光晕；行内 #频道 与 @成员 自动结晶为等宽胶囊。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="细描边输入、胶囊搜索与密钥框" hint="3.5px halo · clear pop">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <RoppoInput
                      value={textVal}
                      onChange={setTextVal}
                      placeholder="输入例行任务标题..."
                    />
                    <RoppoInput
                      pill
                      value={searchVal}
                      onChange={setSearchVal}
                      prefixIcon={<Search size={14} />}
                      shortcutHint="⌘K"
                      placeholder="胶囊搜索分身或聊天记录..."
                    />
                    <RoppoInput
                      type="password"
                      value={secretVal}
                      onChange={setSecretVal}
                      prefixIcon={<KeyRound size={14} />}
                      placeholder="Webhook 签名密钥..."
                    />
                  </div>
                </SectionCard>

                <SectionCard title="令牌标签输入与滚轮数字步进器" hint="tabular-nums · vertical roll">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <TagTokenInput tags={tokenTags} onChange={setTokenTags} />

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        paddingTop: 4,
                      }}
                    >
                      <div>
                        <div style={{ fontSize: 12.8, fontWeight: 500, color: '#18181B' }}>
                          语音语速（Liora）
                        </div>
                        <div style={{ fontSize: 11.5, color: '#8E8E96' }}>
                          点击加减观察数字上下翻滚过渡
                        </div>
                      </div>
                      <RollingStepper
                        value={speedMultiplier}
                        step={0.1}
                        min={0.6}
                        max={2.0}
                        decimals={1}
                        suffix="x"
                        onChange={setSpeedMultiplier}
                      />
                    </div>

                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                      }}
                    >
                      <span style={{ fontSize: 12.8, fontWeight: 500, color: '#18181B' }}>
                        并发子分身数上限
                      </span>
                      <RollingStepper
                        value={maxConcurrency}
                        step={1}
                        min={1}
                        max={16}
                        onChange={setMaxConcurrency}
                      />
                    </div>
                  </div>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 03. CONTROLS ==================== */}
            <section>
              <SectionHeader
                id="controls"
                index="03 / SWITCHES, CHECKBOXES, RADIOS & SLIDERS"
                title="开关、勾选与滑块"
                description="拨杆按住时圆钮呈液态拉长；复选框以 SVG pathLength 笔迹勾画；单选卡沿用标志性 [A]/[B]/[C] 键帽语言。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="液态阻尼拨杆、笔迹复选框与弹性滑块" hint="thumb stretch · SVG draw">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <RoppoSwitch
                      checked={swWake}
                      onChange={setSwWake}
                      label="仅在 @manager 点名时唤醒"
                      description="空闲不扫频道，保持 0 后台 Token 消耗"
                    />
                    <RoppoSwitch
                      checked={swSandbox}
                      onChange={setSwSandbox}
                      accent="green"
                      label="Bot 的云端电脑常驻热备"
                      description="收到 Webhook 后 180ms 内恢复执行现场"
                    />
                    <RoppoSwitch
                      checked={swAutoListen}
                      onChange={setSwAutoListen}
                      label="全频道每条消息自动跟进（已暂停）"
                    />

                    <div
                      style={{
                        paddingTop: 10,
                        borderTop: '1px solid #F2F2F5',
                        display: 'flex',
                        flexWrap: 'wrap',
                        gap: 14,
                      }}
                    >
                      <RoppoCheckbox
                        checked={allChecked}
                        indeterminate={someChecked}
                        onChange={(next) => {
                          setChk1(next);
                          setChk2(next);
                          setChk3(next);
                        }}
                        label="全选工具集"
                      />
                      <RoppoCheckbox
                        checked={chk1}
                        onChange={setChk1}
                        label="Slack 线程"
                      />
                      <RoppoCheckbox
                        checked={chk2}
                        onChange={setChk2}
                        label="GitHub 审核"
                      />
                      <RoppoCheckbox
                        checked={chk3}
                        onChange={setChk3}
                        label="日历巡检"
                      />
                    </div>

                    <div
                      style={{
                        paddingTop: 10,
                        borderTop: '1px solid #F2F2F5',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 12,
                      }}
                    >
                      <RoppoSlider
                        label="回复克制与精炼度"
                        value={sliderTemp}
                        unit="%"
                        onChange={setSliderTemp}
                      />
                      <RoppoSlider
                        label="单日沙盒唤醒预算阈值"
                        value={sliderBudget}
                        min={10}
                        max={200}
                        step={5}
                        unit=" 次"
                        onChange={setSliderBudget}
                      />
                    </div>
                  </div>
                </SectionCard>

                <SectionCard title="键帽式单选卡片组（Roppo Choice 风格）" hint="keycap A/B/C · border spring">
                  <RoppoRadioCards
                    value={radioMode}
                    onChange={setRadioMode}
                    options={[
                      {
                        value: 'mention',
                        keycap: 'A',
                        title: '只在他 @我 时再回（推荐）',
                        desc: '在同一条线程里回复，没人点名时零消耗',
                      },
                      {
                        value: 'keyword',
                        keycap: 'B',
                        title: '命中高优关键词（deploy / 回滚）时唤醒',
                        desc: '执行前先在流内弹出二次确认卡',
                      },
                      {
                        value: 'digest',
                        keycap: 'C',
                        title: '静默归档，每晚 19:00 由 Alex 汇总简报',
                        desc: '适合低优讨论频道与情报流',
                      },
                    ]}
                  />
                </SectionCard>
              </div>
            </section>

            {/* ==================== 04. NAVIGATION ==================== */}
            <section>
              <SectionHeader
                id="navigation"
                index="04 / TABS, SEGMENTED PILLS & STEPPERS"
                title="导航、分段与步骤"
                description="共享 layoutId 底板在切换时继承初速度平滑滑行，支持无外框悬浮胶囊（同右侧栏 动态/资料库）、轨道胶囊与极细下划线。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="三种分段滑块（无框胶囊 / 轨道胶囊 / 底线）" hint="shared layoutId">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                    <div>
                      <div style={{ fontSize: 11.5, color: '#8E8E96', marginBottom: 6 }}>
                        1. 无外框悬浮胶囊（复刻右栏「动态 / 资料库」）
                      </div>
                      <RoppoSegmented
                        id="demo-floating"
                        variant="floating"
                        value={floatingTab}
                        onChange={setFloatingTab}
                        items={[
                          { value: 'activity', label: '动态' },
                          { value: 'knowledge', label: '资料库', badge: '3' },
                          { value: 'logs', label: '唤醒日志' },
                        ]}
                      />
                    </div>

                    <div>
                      <div style={{ fontSize: 11.5, color: '#8E8E96', marginBottom: 6 }}>
                        2. 嵌入式轨道分段器（Segmented Track）
                      </div>
                      <RoppoSegmented
                        id="demo-track"
                        variant="track"
                        value={trackTab}
                        onChange={setTrackTab}
                        items={[
                          { value: 'on-demand', label: '按需唤醒' },
                          { value: 'cron', label: '例行定时' },
                          { value: 'realtime', label: '实时流' },
                        ]}
                      />
                    </div>

                    <div>
                      <div style={{ fontSize: 11.5, color: '#8E8E96', marginBottom: 6 }}>
                        3. 极细墨黑底线导航
                      </div>
                      <RoppoSegmented
                        id="demo-underline"
                        variant="underline"
                        value={underlineTab}
                        onChange={setUnderlineTab}
                        items={[
                          { value: 'overview', label: '全部任务' },
                          { value: 'running', label: '运行中', badge: '3' },
                          { value: 'paused', label: '已暂停' },
                        ]}
                      />
                    </div>
                  </div>
                </SectionCard>

                <SectionCard title="多选过滤胶囊与步骤进度条" hint="chip bounce · capsule step">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
                    <div>
                      <div style={{ fontSize: 11.5, color: '#8E8E96', marginBottom: 8 }}>
                        多选筛选胶囊（点按弹性缩放）
                      </div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 7 }}>
                        {['Slack', 'X 情报', 'GitHub', '运行中', '待拍板'].map(
                          (chip) => {
                            const on = filterChips.includes(chip);
                            return (
                              <motion.button
                                key={chip}
                                type="button"
                                whileHover={{ scale: 1.04 }}
                                whileTap={{ scale: 0.92 }}
                                transition={ROPPO_SPRING_SNAPPY}
                                onClick={() =>
                                  setFilterChips((prev) =>
                                    on
                                      ? prev.filter((c) => c !== chip)
                                      : [...prev, chip]
                                  )
                                }
                                style={{
                                  height: 29,
                                  padding: '0 12px',
                                  borderRadius: 999,
                                  background: on ? '#18181B' : '#F3F3F5',
                                  color: on ? '#FFFFFF' : '#48484F',
                                  fontSize: 12.2,
                                  fontWeight: on ? 600 : 450,
                                }}
                              >
                                {chip}
                              </motion.button>
                            );
                          }
                        )}
                      </div>
                    </div>

                    <div
                      style={{
                        paddingTop: 12,
                        borderTop: '1px solid #F2F2F5',
                      }}
                    >
                      <div style={{ fontSize: 11.5, color: '#8E8E96', marginBottom: 10 }}>
                        自动化规则装配步骤（点击切换）
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 8,
                        }}
                      >
                        {['定位成员', '确认唤醒策略', '挂载线程监听'].map(
                          (stepTitle, idx) => {
                            const done = idx < activeStep;
                            const curr = idx === activeStep;
                            return (
                              <motion.button
                                key={stepTitle}
                                type="button"
                                layout
                                whileTap={{ scale: 0.95 }}
                                onClick={() => setActiveStep(idx)}
                                style={{
                                  flex: curr ? 1.3 : 1,
                                  padding: '8px 11px',
                                  borderRadius: 12,
                                  background: curr
                                    ? '#18181B'
                                    : done
                                      ? '#F3F3F5'
                                      : '#FAFAFC',
                                  border: curr
                                    ? '1px solid #18181B'
                                    : '1px solid #ECECEF',
                                  color: curr
                                    ? '#FFFFFF'
                                    : done
                                      ? '#18181B'
                                      : '#8E8E96',
                                  fontSize: 12,
                                  fontWeight: curr ? 600 : 500,
                                  textAlign: 'left',
                                  whiteSpace: 'nowrap',
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                0{idx + 1} · {stepTitle}
                              </motion.button>
                            );
                          }
                        )}
                      </div>
                    </div>
                  </div>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 05. MENUS & POPOVERS ==================== */}
            <section>
              <SectionHeader
                id="menus"
                index="05 / SELECTS, CROSS-BORDER POPOVERS & MENUS"
                title="下拉、气泡与菜单"
                description="下拉菜单内悬停底色随鼠标平滑游走；悬停卡片完整复刻主理人 Alex 跨栏汇报气泡。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="悬浮下拉选择器（带游走高亮底板）" hint="sliding menu highlight">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                    <RoppoSelect
                      prefixLabel="通话音色"
                      value={voiceVal}
                      onChange={setVoiceVal}
                      options={[
                        { value: 'liora-1.0', label: 'Liora 1.0x', hint: '自然清亮' },
                        { value: 'liora-1.2', label: 'Liora 1.2x', hint: '高效快语速' },
                        { value: 'sol-1.0', label: 'Sol 1.0x', hint: '沉稳男声' },
                        { value: 'vale-0.95', label: 'Vale 0.95x', hint: '柔和叙述' },
                      ]}
                    />
                    <RoppoSelect
                      prefixLabel="推理引擎"
                      value={modelVal}
                      onChange={setModelVal}
                      options={[
                        { value: 'roppo-4-fast', label: 'Roppo 4 Instant', hint: '低延迟监听' },
                        { value: 'roppo-4-heavy', label: 'Roppo 4 Reasoning', hint: '深度代码审核' },
                      ]}
                    />
                  </div>
                </SectionCard>

                <SectionCard title="角色状态悬浮卡与快捷操作菜单" hint="hover popover · context menu">
                  <div
                    style={{
                      display: 'flex',
                      flexWrap: 'wrap',
                      alignItems: 'center',
                      gap: 12,
                    }}
                  >
                    <RoppoHoverCard
                      botName="Alex"
                      botVariant="alex"
                      statusText="先看了一圈，暂时没有要跟进的事。今明两天日历是空的。要是有邮件、文档或跨群的事随时喊我。"
                      trigger={
                        <motion.div
                          whileHover={{ backgroundColor: '#EAEAEF' }}
                          style={{
                            padding: '7px 13px 7px 9px',
                            borderRadius: 999,
                            background: '#F3F3F5',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 7,
                            cursor: 'pointer',
                            fontSize: 12.8,
                            fontWeight: 500,
                          }}
                        >
                          <BlobMascot
                            variant="alex"
                            size={20}
                            interactive={false}
                          />
                          <span>悬停查看 Alex 汇报泡</span>
                        </motion.div>
                      }
                    />

                    {/* Inline Context Action Menu */}
                    <div style={{ position: 'relative' }}>
                      <RoppoButton
                        variant="outline"
                        icon={<MoreHorizontal size={15} />}
                        onClick={() => setContextMenuOpen((o) => !o)}
                      >
                        更多动作
                      </RoppoButton>

                      <AnimatePresence>
                        {contextMenuOpen && (
                          <motion.div
                            initial={{ opacity: 0, y: 6, scale: 0.95 }}
                            animate={{ opacity: 1, y: 0, scale: 1 }}
                            exit={{ opacity: 0, y: 4, scale: 0.96 }}
                            transition={ROPPO_SPRING_SNAPPY}
                            style={{
                              position: 'absolute',
                              right: 0,
                              top: 'calc(100% + 6px)',
                              width: 196,
                              background: '#FFFFFF',
                              border: '1px solid rgba(0,0,0,0.085)',
                              borderRadius: 15,
                              padding: 5,
                              boxShadow: 'var(--shadow-popover)',
                              zIndex: 60,
                            }}
                          >
                            {[
                              { label: '复制会话摘要', kbd: '⌘C', danger: false },
                              { label: '导出为例行任务', kbd: '⌘E', danger: false },
                              { label: '清空历史上下文', kbd: '⌫', danger: true },
                            ].map((item) => (
                              <motion.button
                                key={item.label}
                                type="button"
                                whileHover={{
                                  backgroundColor: item.danger
                                    ? '#FFF1F2'
                                    : '#F3F3F6',
                                }}
                                onClick={() => {
                                  setContextMenuOpen(false);
                                  pushToast({
                                    tone: item.danger ? 'danger' : 'default',
                                    title: `已触发：${item.label}`,
                                  });
                                }}
                                style={{
                                  width: '100%',
                                  padding: '8px 10px',
                                  borderRadius: 10,
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'space-between',
                                  fontSize: 12.5,
                                  color: item.danger ? '#E11D48' : '#18181B',
                                }}
                              >
                                <span>{item.label}</span>
                                <kbd
                                  style={{
                                    fontSize: 10.5,
                                    color: item.danger ? '#FB7185' : '#8E8E96',
                                    fontFamily: 'SF Mono, ui-monospace, monospace',
                                  }}
                                >
                                  {item.kbd}
                                </kbd>
                              </motion.button>
                            ))}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </div>
                  </div>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 06. DIALOGS & COMMAND PALETTE ==================== */}
            <section>
              <SectionHeader
                id="dialogs"
                index="06 / MODALS, DRAWERS & COMMAND PALETTE"
                title="弹窗、抽屉与命令台"
                description="克制的毛玻璃遮罩（blur 6px）配合 0.94→1 弹簧入场，不抢占视觉焦点。"
              />
              <SectionCard
                fullWidth
                title="模态确认框、侧滑检查器抽屉与 ⌘K 全局命令台"
                hint="backdrop blur · Esc / ↑↓ / Enter"
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
                  <RoppoButton
                    variant="primary"
                    icon={<Command size={13.5} />}
                    onClick={() => setCmdOpen(true)}
                  >
                    唤起命令台 (⌘K)
                  </RoppoButton>
                  <RoppoButton
                    variant="secondary"
                    onClick={() => setModalOpen(true)}
                  >
                    打开确认模态框
                  </RoppoButton>
                  <RoppoButton
                    variant="outline"
                    icon={<PanelRight size={14} />}
                    onClick={() => setDrawerOpen(true)}
                  >
                    滑出侧边抽屉 Sheet
                  </RoppoButton>
                </div>
              </SectionCard>
            </section>

            {/* ==================== 07. FEEDBACK & TOASTS ==================== */}
            <section>
              <SectionHeader
                id="feedback"
                index="07 / STACKED TOASTS, BADGES & PROCEDURAL LOADERS"
                title="堆叠通知与加载态"
                description="右下角通知卡默认呈近大远小叠放，鼠标移入即刻扇形展开；加载动画直接由程序化 3D 小 Bot 演绎。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="堆叠弹簧通知（连点后把鼠标移到右下角展开）" hint="deck fan-out">
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <RoppoButton
                      variant="primary"
                      size="sm"
                      icon={<Bell size={12.5} />}
                      onClick={() =>
                        pushToast({
                          tone: 'bot',
                          botVariant: 'slack-manager',
                          title: 'Slack 经理 命中 @manager 唤醒',
                          description: '已在 #ai开发小分队 同一线程内回复 Lương Tú',
                        })
                      }
                    >
                      推送 Bot 通知
                    </RoppoButton>
                    <RoppoButton
                      variant="secondary"
                      size="sm"
                      onClick={() =>
                        pushToast({
                          tone: 'success',
                          title: '32 个未关闭 Issue 审核完毕',
                          description: '仅剩 8 个需改代码，其余已归档',
                        })
                      }
                    >
                      成功回执
                    </RoppoButton>
                    <RoppoButton
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        pushToast({
                          tone: 'default',
                          title: '已暂停自动全量监听',
                          actionLabel: '撤销',
                          onAction: () => setSwAutoListen(true),
                        })
                      }
                    >
                      带撤销动作
                    </RoppoButton>
                    <RoppoButton
                      variant="danger"
                      size="sm"
                      onClick={() =>
                        pushToast({
                          tone: 'danger',
                          title: 'X 情报 Webhook 密钥已过期',
                          description: '6 条高优推文已暂存本地队列',
                        })
                      }
                    >
                      异常提醒
                    </RoppoButton>
                  </div>

                  <div
                    style={{
                      marginTop: 14,
                      paddingTop: 12,
                      borderTop: '1px solid #F2F2F5',
                      display: 'flex',
                      flexWrap: 'wrap',
                      gap: 7,
                    }}
                  >
                    <RoppoBadge tone="running" dot>
                      运行中
                    </RoppoBadge>
                    <RoppoBadge tone="neutral">已暂停</RoppoBadge>
                    <RoppoBadge tone="blue" dot>
                      仅 @我 触发
                    </RoppoBadge>
                    <RoppoBadge tone="amber">待拍板</RoppoBadge>
                    <RoppoBadge tone="danger">密钥过期</RoppoBadge>
                    <RoppoBadge tone="ink" dot>
                      0.00 tok/min
                    </RoppoBadge>
                  </div>
                </SectionCard>

                <SectionCard title="弹性进度条与程序化 Bot 加载指示器" hint="spring bar · procedural SVG">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          fontSize: 12,
                          marginBottom: 6,
                        }}
                      >
                        <span style={{ color: '#55555E' }}>
                          Harness 回归测试进度
                        </span>
                        <span
                          style={{
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                            fontWeight: 600,
                          }}
                        >
                          {progressVal}%
                        </span>
                      </div>
                      <div
                        style={{
                          height: 7,
                          borderRadius: 999,
                          background: '#EFEFF2',
                          overflow: 'hidden',
                        }}
                      >
                        <motion.div
                          animate={{ width: `${progressVal}%` }}
                          transition={ROPPO_SPRING_GLIDE}
                          style={{
                            height: '100%',
                            borderRadius: 999,
                            background: '#18181B',
                          }}
                        />
                      </div>
                      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
                        {[25, 68, 100].map((p) => (
                          <RoppoButton
                            key={p}
                            size="sm"
                            variant={progressVal === p ? 'primary' : 'secondary'}
                            onClick={() => setProgressVal(p)}
                          >
                            {p}%
                          </RoppoButton>
                        ))}
                      </div>
                    </div>

                    {/* 4 Authentic Roppo Bot Procedural Loaders */}
                    <div
                      style={{
                        paddingTop: 10,
                        borderTop: '1px solid #F2F2F5',
                        display: 'grid',
                        gridTemplateColumns: 'repeat(4, 1fr)',
                        gap: 8,
                        textAlign: 'center',
                      }}
                    >
                      {(
                        [
                          { st: 'thinking', label: 'Thinking' },
                          { st: 'orbit', label: 'Orbit' },
                          { st: 'radar', label: 'Radar' },
                          { st: 'writing', label: 'Writing' },
                        ] as const
                      ).map((item) => (
                        <div
                          key={item.st}
                          style={{
                            padding: '10px 4px',
                            borderRadius: 13,
                            background: '#F8F8FA',
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: 6,
                          }}
                        >
                          <BlobMascot
                            variant="slack-manager"
                            size={30}
                            state={item.st}
                            interactive={false}
                            slowMotion={slowMotion}
                          />
                          <span
                            style={{
                              fontSize: 10.8,
                              color: '#6E6E77',
                              fontFamily: 'SF Mono, ui-monospace, monospace',
                            }}
                          >
                            {item.label}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 08. DATA & DISCLOSURE ==================== */}
            <section>
              <SectionHeader
                id="data"
                index="08 / INLINE CHOICE CARDS, ACCORDIONS & TABLES"
                title="决策卡、折叠与表格"
                description="选定即收敛的内联 A/B/C 决策卡、无跳变手风琴面板，以及悬浮行胶囊极简数据表。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(390px, 1fr))',
                  gap: 14,
                }}
              >
                <SectionCard title="内联 A/B/C 折叠决策卡（点选后悬停可重选）" hint="popLayout collapse">
                  <InlineChoiceCard
                    card={demoChoiceCard}
                    onSelectOption={(_id: string, opt: ChoiceOption) => {
                      setDemoChoiceCard((prev) => ({
                        ...prev,
                        selectedKey: opt.key,
                      }));
                      pushToast({
                        tone: 'bot',
                        botVariant: 'alex',
                        title: `已记录策略 [${opt.key}]`,
                        description: opt.label,
                      });
                    }}
                    onResetOption={() =>
                      setDemoChoiceCard((prev) => ({
                        ...prev,
                        selectedKey: null,
                      }))
                    }
                  />
                </SectionCard>

                <SectionCard title="渐进披露手风琴（Spring Accordion）" hint="height auto spring">
                  <RoppoAccordion
                    items={[
                      {
                        id: 'acc-1',
                        title: '为什么空闲时 0 Token 消耗？',
                        meta: '架构',
                        content:
                          '频道事件先经过边缘规则网关做轻量字符串匹配，只有命中 @manager 或预设关键词时才拉起大模型上下文。',
                      },
                      {
                        id: 'acc-2',
                        title: '眼睛为什么能自然透出底色？',
                        meta: 'SVG',
                        content:
                          '采用球面罗德里格斯投影计算视野地平线弧，再直接对身体轮廓做路径布尔挖洞或 SVG mask 镂空。',
                      },
                      {
                        id: 'acc-3',
                        title: '弹簧与三次贝塞尔如何分工？',
                        meta: '动效',
                        content:
                          '有明确时长死线的编排与过渡走可超界三次贝塞尔；目标随时可被打断的指针跟随与装饰变形走 120Hz 半隐式欧拉弹簧。',
                      },
                    ]}
                  />
                </SectionCard>

                <SectionCard
                  fullWidth
                  title="极简无竖线分身监控表（点击用量表头可弹簧重排）"
                  hint="layout row reorder"
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                    <div
                      style={{
                        display: 'grid',
                        gridTemplateColumns: '1.6fr 1.4fr 1fr 84px',
                        padding: '6px 12px',
                        fontSize: 11.5,
                        color: '#8E8E96',
                        fontWeight: 500,
                      }}
                    >
                      <span>分身角色</span>
                      <span>监听范围</span>
                      <button
                        type="button"
                        onClick={() => setSortAsc((s) => !s)}
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          color: '#52525B',
                          fontWeight: 600,
                          textAlign: 'left',
                        }}
                      >
                        <span>今日 Token</span>
                        <ArrowUpDown size={12} />
                      </button>
                      <span style={{ textAlign: 'right' }}>运行开关</span>
                    </div>

                    {sortedRows.map((row) => (
                      <motion.div
                        layout
                        key={row.id}
                        whileHover={{ backgroundColor: '#F6F6F8' }}
                        transition={ROPPO_SPRING_GLIDE}
                        style={{
                          display: 'grid',
                          gridTemplateColumns: '1.6fr 1.4fr 1fr 84px',
                          alignItems: 'center',
                          padding: '9px 12px',
                          borderRadius: 13,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                          }}
                        >
                          <BlobMascot
                            variant={row.variant}
                            size={28}
                            state={row.active ? 'working' : 'sleeping'}
                            slowMotion={slowMotion}
                          />
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              color: '#18181B',
                            }}
                          >
                            {row.name}
                          </span>
                        </div>

                        <span className="inline-token" style={{ justifySelf: 'start' }}>
                          {row.channel}
                        </span>

                        <span
                          style={{
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                            fontSize: 12.5,
                            color: row.tokens === 0 ? '#9A9AA2' : '#18181B',
                          }}
                        >
                          {row.tokens.toLocaleString()} tok
                        </span>

                        <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                          <RoppoSwitch
                            checked={row.active}
                            onChange={(next) =>
                              setRosterRows((prev) =>
                                prev.map((r) =>
                                  r.id === row.id ? { ...r, active: next } : r
                                )
                              )
                            }
                          />
                        </div>
                      </motion.div>
                    ))}
                  </div>
                </SectionCard>
              </div>
            </section>

            {/* ==================== 09. 3D AVATARS ==================== */}
            <section>
              <SectionHeader
                id="avatars"
                index="09 / LIVING 3D MASCOTS & STATE MATRIX"
                title="3D 角色与状态图鉴"
                description="把鼠标移到这排角色附近画圈，观察 5 种不同 3D 几何体同步转头盯住鼠标；点击任意角色可触发弹跳 / 转体交互。"
              />
              <SectionCard
                fullWidth
                title="近距 3D 视线追踪矩阵（点击角色戳一戳，上方胶囊切换全局工作态）"
                hint="Rodrigues 3D sphere · 120Hz Euler spring"
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    gap: 6,
                    marginBottom: 16,
                  }}
                >
                  {(
                    [
                      { key: 'working', label: '工作中 Working' },
                      { key: 'idle', label: '待机 Idle' },
                      { key: 'listening', label: '倾听 Listening' },
                      { key: 'thinking', label: '思考 Thinking' },
                      { key: 'orbit', label: '轨道 Orbit' },
                      { key: 'radar', label: '雷达 Radar' },
                      { key: 'writing', label: '书写 Writing' },
                      { key: 'celebrate', label: '庆祝 Celebrate' },
                      { key: 'sleeping', label: '睡眠 Sleeping' },
                    ] as const
                  ).map((st) => {
                    const active = matrixState === st.key;
                    return (
                      <motion.button
                        key={st.key}
                        type="button"
                        whileTap={{ scale: 0.94 }}
                        onClick={() => setMatrixState(st.key)}
                        style={{
                          padding: '5px 11px',
                          borderRadius: 999,
                          fontSize: 12,
                          fontWeight: active ? 600 : 450,
                          background: active ? '#18181B' : '#F3F3F5',
                          color: active ? '#FFFFFF' : '#48484F',
                        }}
                      >
                        {st.label}
                      </motion.button>
                    );
                  })}
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))',
                    gap: 12,
                  }}
                >
                  {(
                    [
                      {
                        variant: 'alex',
                        name: 'Alex',
                        shape: '3D Teardrop',
                        badge: true,
                      },
                      {
                        variant: 'slack-manager',
                        name: 'Slack 经理',
                        shape: '3D Sphere',
                        badge: false,
                      },
                      {
                        variant: 'x-intel',
                        name: 'X 情报',
                        shape: '3D Pebble',
                        badge: false,
                      },
                      {
                        variant: 'harness-audit',
                        name: 'Harness 审核',
                        shape: '3D Bevel Hex',
                        badge: false,
                      },
                      {
                        variant: 'x-ops',
                        name: 'X 运营',
                        shape: '3D Bronze',
                        badge: false,
                      },
                      {
                        variant: 'grassroots-team',
                        name: '草台班子',
                        shape: '2×2 Live Crew',
                        badge: false,
                      },
                    ] as const
                  ).map((item) => (
                    <motion.div
                      key={item.variant}
                      whileHover={{ y: -2, backgroundColor: '#F3F3F6' }}
                      style={{
                        padding: '18px 12px 14px',
                        borderRadius: 18,
                        background: '#F8F8FA',
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <BlobMascot
                        variant={item.variant}
                        size={56}
                        state={matrixState}
                        showStarBadge={item.badge}
                        starBgColor="#F8F8FA"
                        slowMotion={slowMotion}
                        enableClickPoke
                      />
                      <div style={{ textAlign: 'center' }}>
                        <div
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: '#161618',
                          }}
                        >
                          {item.name}
                        </div>
                        <div
                          style={{
                            fontSize: 10.8,
                            color: '#8E8E96',
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                            marginTop: 1,
                          }}
                        >
                          {item.shape}
                        </div>
                      </div>
                    </motion.div>
                  ))}
                </div>
              </SectionCard>
            </section>
          </div>
        </div>
      </main>

      {/* ==================== OVERLAYS ==================== */}
      <RoppoToastViewport toasts={toasts} onDismiss={dismissToast} />

      <RoppoCommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        commands={commands}
      />

      <RoppoModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title="开启跨频道部署指令拦截？"
        description="开启后，当 Lương Tú 在 #ai开发小分队 发送包含 deploy 或回滚的指令时，Slack 经理会先向你发送确认卡片，不会直接改动线上环境。"
        confirmLabel="开启拦截保护"
        onConfirm={() =>
          pushToast({
            tone: 'success',
            title: '已开启高危指令二次确认保护',
          })
        }
      >
        <div
          style={{
            padding: '10px 12px',
            borderRadius: 13,
            background: '#F7F7F9',
            fontSize: 12.2,
            color: '#52525B',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <Sparkles size={14} color="#248BF5" />
          <span>支持在确认卡上直接按键盘 A / B 快捷放行</span>
        </div>
      </RoppoModal>

      {/* Slide-Over Right Drawer Sheet Demo */}
      <AnimatePresence>
        {drawerOpen && (
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => setDrawerOpen(false)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15, 15, 18, 0.18)',
              backdropFilter: 'blur(4px)',
              zIndex: 130,
              display: 'flex',
              justifyContent: 'flex-end',
            }}
          >
            <motion.div
              initial={{ x: '100%' }}
              animate={{ x: 0 }}
              exit={{ x: '100%' }}
              transition={ROPPO_SPRING_GLIDE}
              onClick={(e) => e.stopPropagation()}
              style={{
                width: 320,
                height: '100%',
                background: '#FFFFFF',
                borderLeft: '1px solid #ECECEF',
                padding: '18px 20px',
                display: 'flex',
                flexDirection: 'column',
                justifyContent: 'space-between',
                boxShadow: '-12px 0 40px rgba(0,0,0,0.08)',
              }}
            >
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    marginBottom: 18,
                  }}
                >
                  <span style={{ fontSize: 15, fontWeight: 600 }}>
                    侧滑检查器 Sheet
                  </span>
                  <RoppoButton
                    variant="ghost"
                    size="icon"
                    icon={<X size={16} />}
                    onClick={() => setDrawerOpen(false)}
                  />
                </div>

                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    padding: '16px 0 22px',
                  }}
                >
                  <BlobMascot
                    variant="harness-audit"
                    size={62}
                    state="coding"
                    slowMotion={slowMotion}
                    enableClickPoke
                  />
                  <div style={{ marginTop: 12, fontSize: 15, fontWeight: 600 }}>
                    Harness 审核配置
                  </div>
                  <div style={{ fontSize: 12, color: '#8E8E96', marginTop: 2 }}>
                    3D 倒角六边形 · 实时监听鼠标视线
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  <RoppoSwitch
                    checked={swWake}
                    onChange={setSwWake}
                    label="自动归档重复提单"
                    description="命中相似度 >92% 时打上 duplicate 标签"
                  />
                  <RoppoSwitch
                    checked={swSandbox}
                    onChange={setSwSandbox}
                    label="在沙盒内自动运行复现脚本"
                  />
                </div>
              </div>

              <div style={{ display: 'flex', gap: 8 }}>
                <RoppoButton
                  variant="secondary"
                  style={{ flex: 1 }}
                  onClick={() => setDrawerOpen(false)}
                >
                  关闭
                </RoppoButton>
                <RoppoButton
                  variant="primary"
                  style={{ flex: 1 }}
                  onClick={() => {
                    setDrawerOpen(false);
                    pushToast({
                      tone: 'bot',
                      botVariant: 'harness-audit',
                      title: 'Harness 抽屉配置已保存',
                    });
                  }}
                >
                  应用变更
                </RoppoButton>
              </div>
            </motion.div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
