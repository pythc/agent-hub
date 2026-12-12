import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  ArrowUp,
  AtSign,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  FileCode2,
  GitBranch,
  Globe,
  Paperclip,
  RotateCcw,
  Search,
  Slash,
  Sparkles,
  Terminal,
  ThumbsUp,
  Volume2,
  X,
} from 'lucide-react';
import { BlobMascot } from '../BlobMascot';
import {
  ROPPO_SPRING_GLIDE,
  ROPPO_SPRING_SNAPPY,
  RoppoCheckbox,
} from '../ui/RoppoPrimitives';

/* ============================================================================
 * 1. RoppoAgentComposer — Rich Agent Composer (`/commands`, `@refs`, attachments, model pill)
 * ========================================================================== */
const SLASH_COMMANDS = [
  { cmd: '/plan', desc: '先拆解执行步骤再动手' },
  { cmd: '/review', desc: '审查当前变更并输出风险项' },
  { cmd: '/browser', desc: '在云端沙盒浏览器中打开并核验' },
  { cmd: '/compact', desc: '压缩历史上下文释放 Token 窗口' },
];

const AT_REFERENCES = [
  { token: '@Slack 经理', kind: '分身' },
  { token: '@Harness 审核', kind: '分身' },
  { token: '@src/slackSocket.ts', kind: '文件' },
  { token: '@#ai开发小分队', kind: '频道' },
];

const STARTER_PROMPTS = [
  '巡检 32 个未关闭 Issue 并生成修复补丁',
  '给 #ai开发小分队 配一条省 Token 监听',
  '压缩上下文并提炼本周长期记忆',
];

export const RoppoAgentComposer: React.FC<{
  onSend?: (payload: { text: string; refs: string[]; files: string[] }) => void;
}> = ({ onSend }) => {
  const [text, setText] = useState('');
  const [refs, setRefs] = useState<string[]>(['@src/slackSocket.ts']);
  const [files, setFiles] = useState<string[]>(['webhook-spec.md']);
  const [menuMode, setMenuMode] = useState<'none' | 'slash' | 'at'>('none');
  const [menuHover, setMenuHover] = useState(0);
  const [modelMode, setModelMode] = useState<'Instant' | 'Reasoning'>('Instant');
  const [focused, setFocused] = useState(false);

  const handleTextChange = (val: string) => {
    setText(val);
    if (val.endsWith('/')) {
      setMenuMode('slash');
      setMenuHover(0);
    } else if (val.endsWith('@')) {
      setMenuMode('at');
      setMenuHover(0);
    } else if (menuMode !== 'none' && !val.includes('/') && !val.includes('@')) {
      setMenuMode('none');
    }
  };

  const submit = () => {
    if (!text.trim() && refs.length === 0) return;
    onSend?.({ text: text.trim() || '按引用上下文执行任务', refs, files });
    setText('');
    setMenuMode('none');
  };

  const hasContent = text.trim().length > 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10, position: 'relative' }}>
      {/* Starter Action Pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {STARTER_PROMPTS.map((p) => (
          <motion.button
            key={p}
            type="button"
            whileHover={{ y: -1, backgroundColor: '#EFEFF3' }}
            whileTap={{ scale: 0.96 }}
            transition={ROPPO_SPRING_SNAPPY}
            onClick={() => setText(p)}
            style={{
              padding: '5.5px 11px',
              borderRadius: 999,
              background: '#F6F6F8',
              fontSize: 12,
              color: '#3A3A42',
            }}
          >
            {p}
          </motion.button>
        ))}
      </div>

      {/* Floating Slash / @ Reference Menu */}
      <AnimatePresence>
        {menuMode !== 'none' && (
          <motion.div
            initial={{ opacity: 0, y: 8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 6, scale: 0.97 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              background: '#FFFFFF',
              border: '1px solid rgba(0,0,0,0.085)',
              borderRadius: 16,
              padding: 5,
              boxShadow: 'var(--shadow-popover)',
            }}
          >
            <div
              style={{
                padding: '4px 9px 6px',
                fontSize: 11,
                color: '#8E8E96',
                display: 'flex',
                justifyContent: 'space-between',
              }}
            >
              <span>{menuMode === 'slash' ? '斜杠指令' : '引用上下文与分身'}</span>
              <button
                type="button"
                onClick={() => setMenuMode('none')}
                style={{ color: '#8E8E96' }}
              >
                <X size={12} />
              </button>
            </div>
            {(menuMode === 'slash' ? SLASH_COMMANDS : AT_REFERENCES).map(
              (item, idx) => {
                const active = idx === menuHover;
                const keyLabel = 'cmd' in item ? item.cmd : item.token;
                const subLabel = 'desc' in item ? item.desc : item.kind;
                return (
                  <button
                    type="button"
                    key={keyLabel}
                    onMouseEnter={() => setMenuHover(idx)}
                    onClick={() => {
                      if ('cmd' in item) {
                        setText((prev) =>
                          prev.endsWith('/')
                            ? `${prev.slice(0, -1)}${item.cmd} `
                            : `${item.cmd} ${prev}`
                        );
                      } else {
                        if (!refs.includes(item.token)) {
                          setRefs([...refs, item.token]);
                        }
                        if (text.endsWith('@')) setText(text.slice(0, -1));
                      }
                      setMenuMode('none');
                    }}
                    style={{
                      position: 'relative',
                      width: '100%',
                      padding: '7.5px 10px',
                      borderRadius: 10,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      fontSize: 12.5,
                      textAlign: 'left',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="composer-menu-glide"
                        transition={ROPPO_SPRING_GLIDE}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: 10,
                          background: '#F3F3F6',
                          zIndex: 0,
                        }}
                      />
                    )}
                    <span
                      style={{
                        position: 'relative',
                        zIndex: 1,
                        fontFamily: 'SF Mono, ui-monospace, monospace',
                        fontWeight: 600,
                        color: '#18181B',
                      }}
                    >
                      {keyLabel}
                    </span>
                    <span
                      style={{
                        position: 'relative',
                        zIndex: 1,
                        fontSize: 11.8,
                        color: '#787880',
                      }}
                    >
                      {subLabel}
                    </span>
                  </button>
                );
              }
            )}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Main Squircle Composer Box */}
      <motion.div
        layout
        animate={{
          borderColor: focused ? '#18181B' : '#E5E5EA',
          boxShadow: focused
            ? '0 6px 24px rgba(0,0,0,0.06), 0 0 0 3px rgba(24,24,27,0.05)'
            : 'var(--shadow-composer)',
        }}
        transition={{ layout: ROPPO_SPRING_GLIDE, duration: 0.16 }}
        style={{
          borderRadius: 22,
          background: '#FFFFFF',
          border: '1px solid #E5E5EA',
          padding: '10px 11px 9px 13px',
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
        }}
      >
        {/* Context & Attachment Chips Tray */}
        <AnimatePresence initial={false}>
          {(refs.length > 0 || files.length > 0) && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0 }}
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 6,
                overflow: 'hidden',
              }}
            >
              {refs.map((r) => (
                <motion.span
                  layout
                  key={r}
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.78 }}
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 4,
                    padding: '2.5px 8px',
                    borderRadius: 8,
                    background: '#F3F3F5',
                    fontSize: 11.8,
                    fontFamily: 'SF Mono, ui-monospace, monospace',
                    color: '#18181B',
                    fontWeight: 500,
                  }}
                >
                  <span>{r}</span>
                  <button
                    type="button"
                    onClick={() => setRefs(refs.filter((x) => x !== r))}
                    style={{ color: '#8E8E96', display: 'inline-flex' }}
                  >
                    <X size={11} />
                  </button>
                </motion.span>
              ))}

              {files.map((f) => (
                <motion.span
                  layout
                  key={f}
                  initial={{ opacity: 0, scale: 0.8 }}
                  animate={{ opacity: 1, scale: 1 }}
                  exit={{ opacity: 0, scale: 0.78 }}
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 5,
                    padding: '2.5px 8.5px',
                    borderRadius: 8,
                    background: '#F7F7F9',
                    border: '1px solid #EAEAEF',
                    fontSize: 11.8,
                    color: '#3A3A42',
                  }}
                >
                  <FileCode2 size={12} color="#6E6E77" />
                  <span>{f}</span>
                  <button
                    type="button"
                    onClick={() => setFiles(files.filter((x) => x !== f))}
                    style={{ color: '#8E8E96', display: 'inline-flex' }}
                  >
                    <X size={11} />
                  </button>
                </motion.span>
              ))}
            </motion.div>
          )}
        </AnimatePresence>

        {/* Input Field */}
        <input
          value={text}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => handleTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
          placeholder="输入指令，敲 / 唤起技能，敲 @ 引用文件或分身..."
          style={{
            width: '100%',
            fontSize: 13.5,
            color: '#18181B',
            padding: '2px 0',
          }}
        />

        {/* Bottom Action Toolbar */}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#EAEAEF' }}
              whileTap={{ scale: 0.9 }}
              onClick={() => {
                const sample = `log-${files.length + 1}.txt`;
                setFiles([...files, sample]);
              }}
              title="添加附件"
              style={{
                width: 28,
                height: 28,
                borderRadius: 999,
                background: '#F3F3F5',
                color: '#5E5E66',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Paperclip size={13.5} />
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#EAEAEF' }}
              whileTap={{ scale: 0.9 }}
              onClick={() =>
                setMenuMode((m) => (m === 'slash' ? 'none' : 'slash'))
              }
              title="斜杠指令"
              style={{
                height: 28,
                padding: '0 9px',
                borderRadius: 999,
                background: menuMode === 'slash' ? '#18181B' : '#F3F3F5',
                color: menuMode === 'slash' ? '#FFFFFF' : '#52525B',
                fontSize: 11.8,
                fontWeight: 500,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
              }}
            >
              <Slash size={11.5} />
              <span>指令</span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#EAEAEF' }}
              whileTap={{ scale: 0.9 }}
              onClick={() => setMenuMode((m) => (m === 'at' ? 'none' : 'at'))}
              title="引用上下文"
              style={{
                height: 28,
                padding: '0 9px',
                borderRadius: 999,
                background: menuMode === 'at' ? '#18181B' : '#F3F3F5',
                color: menuMode === 'at' ? '#FFFFFF' : '#52525B',
                fontSize: 11.8,
                fontWeight: 500,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 3,
              }}
            >
              <AtSign size={12} />
              <span>引用</span>
            </motion.button>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {/* Model Speed/Depth Pill */}
            <motion.button
              type="button"
              whileTap={{ scale: 0.94 }}
              onClick={() =>
                setModelMode((m) => (m === 'Instant' ? 'Reasoning' : 'Instant'))
              }
              style={{
                height: 27,
                padding: '0 10px',
                borderRadius: 999,
                background: '#F5F5F7',
                fontSize: 11.5,
                fontWeight: 500,
                color: '#52525B',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              <Sparkles
                size={11.5}
                color={modelMode === 'Reasoning' ? '#248BF5' : '#8E8E96'}
              />
              <span>Roppo 4 · {modelMode}</span>
            </motion.button>

            {/* Morphing Voice <-> Send Button */}
            <motion.button
              type="button"
              whileHover={{ scale: 1.06 }}
              whileTap={{ scale: 0.9 }}
              transition={ROPPO_SPRING_SNAPPY}
              onClick={submit}
              style={{
                width: 30,
                height: 30,
                borderRadius: 999,
                background: '#18181B',
                color: '#FFFFFF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <AnimatePresence mode="wait" initial={false}>
                {hasContent ? (
                  <motion.span
                    key="up"
                    initial={{ opacity: 0, scale: 0.5, rotate: -30 }}
                    animate={{ opacity: 1, scale: 1, rotate: 0 }}
                    exit={{ opacity: 0, scale: 0.5 }}
                    transition={ROPPO_SPRING_SNAPPY}
                    style={{ display: 'flex' }}
                  >
                    <ArrowUp size={15.5} strokeWidth={2.4} />
                  </motion.span>
                ) : (
                  <motion.span
                    key="bars"
                    initial={{ opacity: 0, scale: 0.6 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.6 }}
                    style={{ display: 'flex', alignItems: 'center', gap: 2 }}
                  >
                    {[6, 12, 9, 11, 6].map((h, i) => (
                      <span
                        key={i}
                        style={{
                          width: 1.8,
                          height: h,
                          borderRadius: 99,
                          background: '#FFFFFF',
                          display: 'block',
                        }}
                      />
                    ))}
                  </motion.span>
                )}
              </AnimatePresence>
            </motion.button>
          </div>
        </div>
      </motion.div>
    </div>
  );
};

/* ============================================================================
 * 2. RoppoMessageUnit — Hover Floating Micro-Toolbar + Inline Citation Links
 * ========================================================================== */
export const RoppoMessageUnit: React.FC<{
  onBranch?: () => void;
  onRetry?: () => void;
}> = ({ onBranch, onRetry }) => {
  const [hovered, setHovered] = useState(false);
  const [copied, setCopied] = useState(false);
  const [liked, setLiked] = useState(false);
  const [hoveredRef, setHoveredRef] = useState<string | null>(null);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => {
        setHovered(false);
        setHoveredRef(null);
      }}
      style={{ position: 'relative', paddingBottom: 12 }}
    >
      <div
        style={{
          maxWidth: 520,
          background: 'var(--bg-bot-bubble)',
          borderRadius: 18,
          padding: '10px 15px',
          fontSize: 13.2,
          lineHeight: 1.6,
          color: '#1C1C20',
        }}
      >
        <span>
          已经定位完重连根因：断线后未重置指数退避计时器（见{' '}
        </span>
        <span
          onMouseEnter={() => setHoveredRef('slackSocket.ts:48')}
          onMouseLeave={() => setHoveredRef(null)}
          style={{
            position: 'relative',
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            padding: '1px 7px',
            margin: '0 2px',
            borderRadius: 999,
            background: '#FFFFFF',
            border: '1px solid #E4E4EA',
            fontSize: 11.8,
            fontFamily: 'SF Mono, ui-monospace, monospace',
            color: '#18181B',
            cursor: 'pointer',
          }}
        >
          <span>slackSocket.ts:48</span>
          <ExternalLink size={10.5} color="#787880" />

          <AnimatePresence>
            {hoveredRef === 'slackSocket.ts:48' && (
              <motion.div
                initial={{ opacity: 0, y: 4, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: 3, scale: 0.96 }}
                transition={ROPPO_SPRING_SNAPPY}
                style={{
                  position: 'absolute',
                  left: 0,
                  bottom: 'calc(100% + 6px)',
                  width: 248,
                  background: '#18181B',
                  color: '#F4F4F6',
                  borderRadius: 12,
                  padding: '8px 10px',
                  fontSize: 11.2,
                  lineHeight: 1.45,
                  boxShadow: '0 10px 26px rgba(0,0,0,0.18)',
                  zIndex: 40,
                  pointerEvents: 'none',
                }}
              >
                <div style={{ color: '#9CA3AF', marginBottom: 3 }}>
                  src/listeners/slackSocket.ts
                </div>
                <code>retryCount = 0; // reset on pong</code>
              </motion.div>
            )}
          </AnimatePresence>
        </span>
        <span>
          ），同时把 `#ai开发小分队` 的线程去重锁合并到了同一层。悬停本气泡查看浮动操作条。
        </span>
      </div>

      {/* Floating Frosted Micro-Toolbar */}
      <AnimatePresence>
        {hovered && (
          <motion.div
            initial={{ opacity: 0, y: 4, scale: 0.95 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 3, scale: 0.96 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              position: 'absolute',
              left: 10,
              bottom: -10,
              background: 'rgba(255, 255, 255, 0.94)',
              backdropFilter: 'blur(10px)',
              border: '1px solid #EAEAEF',
              borderRadius: 999,
              padding: '3px 5px',
              boxShadow: '0 4px 14px rgba(0, 0, 0, 0.06)',
              display: 'inline-flex',
              alignItems: 'center',
              gap: 2,
              zIndex: 20,
            }}
          >
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5' }}
              whileTap={{ scale: 0.88 }}
              onClick={() => {
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1400);
              }}
              title="复制消息"
              style={{
                width: 25,
                height: 25,
                borderRadius: 999,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: copied ? '#16A34A' : '#5E5E66',
              }}
            >
              {copied ? <Check size={12.5} /> : <Copy size={12.5} />}
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5' }}
              whileTap={{ scale: 0.88 }}
              onClick={onRetry}
              title="重新生成"
              style={{
                width: 25,
                height: 25,
                borderRadius: 999,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#5E5E66',
              }}
            >
              <RotateCcw size={12.5} />
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5' }}
              whileTap={{ scale: 0.88 }}
              onClick={onBranch}
              title="从此处创建对话分支"
              style={{
                height: 25,
                padding: '0 8px',
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                fontSize: 11.2,
                fontWeight: 500,
                color: '#52525B',
              }}
            >
              <GitBranch size={12} />
              <span>分支</span>
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5' }}
              whileTap={{ scale: 0.88 }}
              title="语音朗读"
              style={{
                width: 25,
                height: 25,
                borderRadius: 999,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#5E5E66',
              }}
            >
              <Volume2 size={12.5} />
            </motion.button>

            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5' }}
              whileTap={{ scale: 0.82 }}
              onClick={() => setLiked((v) => !v)}
              title="有帮助"
              style={{
                width: 25,
                height: 25,
                borderRadius: 999,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: liked ? '#18181B' : '#5E5E66',
              }}
            >
              <ThumbsUp size={12} fill={liked ? '#18181B' : 'none'} />
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

/* ============================================================================
 * 3. RoppoThinkingCard — Minimalist Collapsible Reasoning Trace
 * ========================================================================== */
export const RoppoThinkingCard: React.FC<{
  active?: boolean;
  durationLabel?: string;
  steps?: string[];
  defaultExpanded?: boolean;
}> = ({
  active = false,
  durationLabel = '思考了 1.8s',
  steps = [
    '检索 #ai开发小分队 成员列表，匹配发音相近的 lu tong → Lương Tú (@luongtueb85)',
    '对比全量频道监听（每条消息消耗 ~650 tok）与仅 @manager 事件唤醒（空闲 0 tok）',
    '检测到已有暂停态自动监听任务，保持关闭以避免重复触发，向用户发起 A/B 确认卡',
  ],
  defaultExpanded = false,
}) => {
  const [expanded, setExpanded] = useState(defaultExpanded);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
      <motion.button
        type="button"
        onClick={() => setExpanded((e) => !e)}
        whileHover={{ backgroundColor: '#EFEFF3' }}
        whileTap={{ scale: 0.97 }}
        transition={ROPPO_SPRING_SNAPPY}
        style={{
          height: 30,
          padding: '0 11px 0 8px',
          borderRadius: 999,
          background: '#F5F5F7',
          display: 'inline-flex',
          alignItems: 'center',
          gap: 7,
          fontSize: 12.2,
          color: '#52525B',
          fontWeight: 500,
        }}
      >
        <BlobMascot
          variant="slack-manager"
          size={17}
          state={active ? 'thinking' : 'idle'}
          interactive={false}
        />
        <span>{active ? '正在推演最优监听路径...' : durationLabel}</span>
        <motion.span
          animate={{ rotate: expanded ? 90 : 0 }}
          transition={ROPPO_SPRING_SNAPPY}
          style={{ display: 'inline-flex', color: '#8E8E96' }}
        >
          <ChevronRight size={13.5} />
        </motion.span>
      </motion.button>

      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{
              height: ROPPO_SPRING_GLIDE,
              opacity: { duration: 0.16 },
            }}
            style={{ overflow: 'hidden', width: '100%', maxWidth: 510 }}
          >
            <div
              style={{
                marginTop: 7,
                marginLeft: 12,
                paddingLeft: 13,
                borderLeft: '1.5px solid #E6E6EC',
                display: 'flex',
                flexDirection: 'column',
                gap: 7,
              }}
            >
              {steps.map((s, idx) => (
                <motion.div
                  key={idx}
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ delay: idx * 0.04 }}
                  style={{
                    fontSize: 12.2,
                    lineHeight: 1.52,
                    color: '#6E6E77',
                  }}
                >
                  {s}
                </motion.div>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

/* ============================================================================
 * 4. RoppoToolTrace — Grouped / Expandable Tool Execution & Web Search Trace
 * ========================================================================== */
export interface ToolCallStep {
  id: string;
  tool: string;
  target: string;
  kind: 'slack' | 'web' | 'code' | 'shell';
  latency: string;
  status: 'done' | 'running';
  output: string;
}

const DEFAULT_TOOLS: ToolCallStep[] = [
  {
    id: 'tc-1',
    tool: 'slack.members.search',
    target: 'query="lu tong" · #ai开发小分队',
    kind: 'slack',
    latency: '118ms',
    status: 'done',
    output: 'Matched user: Lương Tú (@luongtueb85, alias: muelsyse, channel_member: true)',
  },
  {
    id: 'tc-2',
    tool: 'web.docs.lookup',
    target: 'api.slack.com/events/app_mention',
    kind: 'web',
    latency: '184ms',
    status: 'done',
    output: 'app_mention fires strictly on explicit @bot_id; thread_ts preserved for zero-noise replies.',
  },
  {
    id: 'tc-3',
    tool: 'fs.grep',
    target: 'src/listeners/slackSocket.ts',
    kind: 'code',
    latency: '32ms',
    status: 'done',
    output: 'Found paused listener rule `auto_scan_all_messages` (enabled: false).',
  },
];

export const RoppoToolTrace: React.FC<{ steps?: ToolCallStep[] }> = ({
  steps = DEFAULT_TOOLS,
}) => {
  const [openId, setOpenId] = useState<string | null>(null);

  const iconFor = (k: ToolCallStep['kind']) => {
    if (k === 'web') return <Globe size={12.5} color="#6E6E77" />;
    if (k === 'code') return <FileCode2 size={12.5} color="#6E6E77" />;
    if (k === 'shell') return <Terminal size={12.5} color="#6E6E77" />;
    return <Search size={12.5} color="#6E6E77" />;
  };

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 512,
        borderRadius: 16,
        border: '1px solid #ECECEF',
        background: '#FFFFFF',
        overflow: 'hidden',
      }}
    >
      {steps.map((step, idx) => {
        const expanded = openId === step.id;
        return (
          <div
            key={step.id}
            style={{
              borderTop: idx > 0 ? '1px solid #F3F3F6' : undefined,
            }}
          >
            <motion.button
              type="button"
              onClick={() => setOpenId(expanded ? null : step.id)}
              whileHover={{ backgroundColor: '#FAFAFC' }}
              whileTap={{ scale: 0.992 }}
              style={{
                width: '100%',
                padding: '8.5px 12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                textAlign: 'left',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  minWidth: 0,
                }}
              >
                {iconFor(step.kind)}
                <span
                  style={{
                    fontFamily: 'SF Mono, ui-monospace, monospace',
                    fontSize: 11.8,
                    fontWeight: 600,
                    color: '#18181B',
                    flexShrink: 0,
                  }}
                >
                  {step.tool}
                </span>
                <span
                  style={{
                    fontSize: 11.8,
                    color: '#787880',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {step.target}
                </span>
              </div>

              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 7,
                  flexShrink: 0,
                }}
              >
                <span
                  style={{
                    fontFamily: 'SF Mono, ui-monospace, monospace',
                    fontSize: 10.8,
                    color: '#9A9AA2',
                  }}
                >
                  {step.latency}
                </span>
                {step.status === 'running' ? (
                  <motion.span
                    animate={{ opacity: [0.35, 1, 0.35] }}
                    transition={{ duration: 1, repeat: Infinity }}
                    style={{
                      width: 7,
                      height: 7,
                      borderRadius: 99,
                      background: '#248BF5',
                      display: 'block',
                    }}
                  />
                ) : (
                  <Check size={12.5} color="#16A34A" strokeWidth={2.4} />
                )}
                <motion.span
                  animate={{ rotate: expanded ? 180 : 0 }}
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{ display: 'inline-flex', color: '#9A9AA2' }}
                >
                  <ChevronDown size={13} />
                </motion.span>
              </div>
            </motion.button>

            <AnimatePresence initial={false}>
              {expanded && (
                <motion.div
                  initial={{ height: 0, opacity: 0 }}
                  animate={{ height: 'auto', opacity: 1 }}
                  exit={{ height: 0, opacity: 0 }}
                  transition={{
                    height: ROPPO_SPRING_GLIDE,
                    opacity: { duration: 0.15 },
                  }}
                  style={{ overflow: 'hidden' }}
                >
                  <div
                    style={{
                      margin: '0 12px 10px',
                      padding: '8px 10px',
                      borderRadius: 10,
                      background: '#F7F7F9',
                      fontFamily: 'SF Mono, ui-monospace, monospace',
                      fontSize: 11.3,
                      lineHeight: 1.5,
                      color: '#484852',
                    }}
                  >
                    {step.output}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        );
      })}
    </div>
  );
};

/* ============================================================================
 * 5. RoppoPlanChecklist — Live Agent Execution Plan & Interactive Todo Card
 * ========================================================================== */
export interface PlanTaskItem {
  id: string;
  title: string;
  status: 'done' | 'in_progress' | 'pending';
  detail?: string;
}

const INITIAL_PLAN: PlanTaskItem[] = [
  {
    id: 'p1',
    title: '定位 Lương Tú (@luongtueb85) 所在 Slack 频道',
    status: 'done',
    detail: '已确认同在 #ai开发小分队',
  },
  {
    id: 'p2',
    title: '向用户确认唤醒粒度（仅 @manager 点名触发）',
    status: 'done',
    detail: '已选方案 A · 空闲零消耗',
  },
  {
    id: 'p3',
    title: '挂载同线程回复钩子并锁定旧自动监听为暂停态',
    status: 'in_progress',
    detail: '正在写入 socket 过滤表...',
  },
  {
    id: 'p4',
    title: '执行沙盒连通性自检并输出监听摘要',
    status: 'pending',
  },
];

export const RoppoPlanChecklist: React.FC = () => {
  const [tasks, setTasks] = useState<PlanTaskItem[]>(INITIAL_PLAN);

  const doneCount = tasks.filter((t) => t.status === 'done').length;
  const pct = Math.round((doneCount / tasks.length) * 100);

  const cycleTask = (id: string) => {
    setTasks((prev) =>
      prev.map((t) => {
        if (t.id !== id) return t;
        const nextStatus: PlanTaskItem['status'] =
          t.status === 'done'
            ? 'pending'
            : t.status === 'pending'
              ? 'in_progress'
              : 'done';
        return { ...t, status: nextStatus };
      })
    );
  };

  return (
    <div
      style={{
        width: '100%',
        maxWidth: 512,
        background: '#FFFFFF',
        border: '1px solid #ECECEF',
        borderRadius: 18,
        padding: '13px 15px',
        display: 'flex',
        flexDirection: 'column',
        gap: 11,
      }}
    >
      {/* Header + Capsule Progress */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 7 }}>
          <BlobMascot
            variant="harness-audit"
            size={18}
            state={doneCount === tasks.length ? 'celebrate' : 'coding'}
            interactive={false}
          />
          <span style={{ fontSize: 12.8, fontWeight: 600, color: '#161618' }}>
            执行计划与步骤清单
          </span>
        </div>

        <span
          style={{
            fontSize: 11.3,
            fontFamily: 'SF Mono, ui-monospace, monospace',
            fontWeight: 600,
            padding: '2px 8px',
            borderRadius: 999,
            background: doneCount === tasks.length ? '#ECFDF3' : '#F3F3F5',
            color: doneCount === tasks.length ? '#15803D' : '#52525B',
          }}
        >
          {doneCount}/{tasks.length}
        </span>
      </div>

      {/* Slim Spring Progress Bar */}
      <div
        style={{
          height: 4,
          borderRadius: 999,
          background: '#EFEFF2',
          overflow: 'hidden',
        }}
      >
        <motion.div
          animate={{ width: `${pct}%` }}
          transition={ROPPO_SPRING_GLIDE}
          style={{
            height: '100%',
            borderRadius: 999,
            background: doneCount === tasks.length ? '#22C55E' : '#18181B',
          }}
        />
      </div>

      {/* Task Rows */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
        {tasks.map((task) => {
          const isDone = task.status === 'done';
          const isRunning = task.status === 'in_progress';
          return (
            <motion.div
              layout
              key={task.id}
              onClick={() => cycleTask(task.id)}
              whileHover={{ backgroundColor: '#F8F8FA' }}
              style={{
                padding: '6px 8px',
                margin: '0 -8px',
                borderRadius: 11,
                display: 'flex',
                alignItems: 'flex-start',
                gap: 9,
                cursor: 'pointer',
              }}
            >
              <div
                onClick={(e) => e.stopPropagation()}
                style={{ marginTop: 1 }}
              >
                <RoppoCheckbox
                  checked={isDone}
                  indeterminate={isRunning}
                  onChange={() => cycleTask(task.id)}
                />
              </div>

              <div style={{ flex: 1, minWidth: 0 }}>
                <div
                  style={{
                    fontSize: 12.8,
                    fontWeight: isRunning ? 600 : 450,
                    color: isDone ? '#8E8E96' : '#18181B',
                    textDecoration: isDone ? 'line-through' : 'none',
                    lineHeight: 1.4,
                  }}
                >
                  {task.title}
                </div>
                {task.detail && (
                  <div
                    style={{
                      fontSize: 11.3,
                      color: isRunning ? '#248BF5' : '#9A9AA2',
                      marginTop: 2,
                    }}
                  >
                    {task.detail}
                  </div>
                )}
              </div>
            </motion.div>
          );
        })}
      </div>
    </div>
  );
};
