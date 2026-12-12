import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  BookmarkPlus,
  Calendar,
  Check,
  Clock,
  Download,
  Eye,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Github,
  MessageSquare,
  Minimize2,
  RotateCcw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ROPPO_SPRING_GLIDE,
  ROPPO_SPRING_SNAPPY,
  RoppoBadge,
  RoppoButton,
  RoppoSegmented,
  RoppoSwitch,
} from '../ui/RoppoPrimitives';

/* ============================================================================
 * 1. RoppoDeliveryArtifacts — Deliverable File Cards + Inline Document Preview
 * ========================================================================== */
interface ArtifactFile {
  id: string;
  name: string;
  meta: string;
  kind: 'md' | 'csv' | 'code';
  previewTitle: string;
  previewBody: string;
}

const ARTIFACTS: ArtifactFile[] = [
  {
    id: 'af-1',
    name: 'slack-listen-policy.md',
    meta: 'Markdown · 2.4 KB · 刚刚生成',
    kind: 'md',
    previewTitle: '#ai开发小分队 按需唤醒策略说明',
    previewBody:
      '1. 触发条件：仅当 @luongtueb85 (muelsyse) 显式包含 @manager 时唤醒。\n2. 回复位置：严格复用原消息 thread_ts，不刷主频道。\n3. 成本控制：旧全量自动监听保持已暂停状态，空闲期 0 Token 消耗。',
  },
  {
    id: 'af-2',
    name: 'harness-issue-triage-32.csv',
    meta: '表格数据 · 32 行 · 已核验',
    kind: 'csv',
    previewTitle: '32 个未关闭 Issue 分类结果摘要',
    previewBody:
      '• 已在近期提交修复待关闭：19 项\n• 重复提单（已关联主单）：5 项\n• 需修改代码（重点：socket-reconnect / scroll-anchor）：8 项',
  },
  {
    id: 'af-3',
    name: 'socket-reconnect.patch',
    meta: 'Git Patch · +24 -6 · 测试通过',
    kind: 'code',
    previewTitle: '指数退避重置与心跳恢复补丁',
    previewBody:
      'onPong(() => { this.retryAttempt = 0; this.lastHealthyAt = Date.now(); });',
  },
];

export const RoppoDeliveryArtifacts: React.FC = () => {
  const [previewId, setPreviewId] = useState<string | null>('af-1');
  const [downloadedIds, setDownloadedIds] = useState<string[]>([]);

  const iconFor = (k: ArtifactFile['kind']) => {
    if (k === 'csv') return <FileSpreadsheet size={15} color="#16A34A" />;
    if (k === 'code') return <FileCode2 size={15} color="#248BF5" />;
    return <FileText size={15} color="#18181B" />;
  };

  const activeFile = ARTIFACTS.find((a) => a.id === previewId) ?? null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 8,
        }}
      >
        {ARTIFACTS.map((file) => {
          const selected = previewId === file.id;
          const downloaded = downloadedIds.includes(file.id);
          return (
            <motion.div
              key={file.id}
              whileHover={{ y: -1 }}
              whileTap={{ scale: 0.985 }}
              onClick={() => setPreviewId(selected ? null : file.id)}
              style={{
                padding: '10px 12px',
                borderRadius: 15,
                background: selected ? '#F6F6F9' : '#FFFFFF',
                border: selected ? '1px solid #18181B' : '1px solid #ECECEF',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
                cursor: 'pointer',
                transition: 'border-color 0.15s ease',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 9,
                  minWidth: 0,
                }}
              >
                <span
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 10,
                    background: '#F3F3F5',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {iconFor(file.kind)}
                </span>
                <div style={{ minWidth: 0 }}>
                  <div
                    style={{
                      fontSize: 12.4,
                      fontWeight: 600,
                      color: '#18181B',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {file.name}
                  </div>
                  <div
                    style={{
                      fontSize: 10.8,
                      color: '#8E8E96',
                      marginTop: 1.5,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {file.meta}
                  </div>
                </div>
              </div>

              <motion.button
                type="button"
                whileTap={{ scale: 0.86 }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (!downloaded) {
                    setDownloadedIds([...downloadedIds, file.id]);
                  }
                }}
                title="下载产物"
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  background: downloaded ? '#ECFDF3' : '#F3F3F5',
                  color: downloaded ? '#16A34A' : '#5E5E66',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flexShrink: 0,
                }}
              >
                {downloaded ? <Check size={12.5} /> : <Download size={12.5} />}
              </motion.button>
            </motion.div>
          );
        })}
      </div>

      {/* Inline Artifact Workbench Preview */}
      <AnimatePresence initial={false}>
        {activeFile && (
          <motion.div
            key={activeFile.id}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ height: ROPPO_SPRING_GLIDE, opacity: { duration: 0.16 } }}
            style={{ overflow: 'hidden' }}
          >
            <div
              style={{
                padding: '13px 15px',
                borderRadius: 16,
                background: '#FAFAFC',
                border: '1px solid #ECECEF',
              }}
            >
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  marginBottom: 6,
                }}
              >
                <span
                  style={{
                    fontSize: 12.6,
                    fontWeight: 600,
                    color: '#161618',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Eye size={13} color="#787880" />
                  <span>{activeFile.previewTitle}</span>
                </span>
                <span
                  style={{
                    fontSize: 11,
                    color: '#9A9AA2',
                    fontFamily: 'SF Mono, ui-monospace, monospace',
                  }}
                >
                  {activeFile.name}
                </span>
              </div>
              <pre
                style={{
                  fontSize: 12,
                  lineHeight: 1.6,
                  color: '#4A4A55',
                  whiteSpace: 'pre-wrap',
                  fontFamily:
                    activeFile.kind === 'code'
                      ? 'SF Mono, ui-monospace, monospace'
                      : 'inherit',
                }}
              >
                {activeFile.previewBody}
              </pre>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};

/* ============================================================================
 * 2. RoppoContextInspector — Monochromatic Context Window & `/compact` Compactor
 * ========================================================================== */
export const RoppoContextInspector: React.FC = () => {
  const [compacted, setCompacted] = useState(false);
  const [hoveredSeg, setHoveredSeg] = useState<string | null>(null);

  const segments = compacted
    ? [
        { key: 'sys', label: '系统与技能', pct: 8, tok: '10.2k', color: '#18181B' },
        { key: 'mem', label: '长期记忆', pct: 10, tok: '12.8k', color: '#52525B' },
        { key: 'tool', label: '已折叠摘要', pct: 6, tok: '7.6k', color: '#A1A1AA' },
        { key: 'chat', label: '近期对话', pct: 5, tok: '6.4k', color: '#D4D4DC' },
      ]
    : [
        { key: 'sys', label: '系统与技能', pct: 8, tok: '10.2k', color: '#18181B' },
        { key: 'mem', label: '长期记忆', pct: 12, tok: '15.4k', color: '#52525B' },
        { key: 'tool', label: '工具原始输出', pct: 34, tok: '43.5k', color: '#8E8E98' },
        { key: 'chat', label: '历史对话流', pct: 18, tok: '23.0k', color: '#CACAD2' },
      ];

  const totalPct = segments.reduce((acc, s) => acc + s.pct, 0);
  const activeInfo = segments.find((s) => s.key === hoveredSeg);

  return (
    <div
      style={{
        border: '1px solid #ECECEF',
        borderRadius: 18,
        background: '#FFFFFF',
        padding: '14px 16px',
        display: 'flex',
        flexDirection: 'column',
        gap: 12,
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <div>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#161618' }}>
            上下文窗口占用 · {totalPct}%
          </div>
          <div style={{ fontSize: 11.5, color: '#8E8E96', marginTop: 1.5 }}>
            {activeInfo
              ? `${activeInfo.label}：${activeInfo.tok} tokens (${activeInfo.pct}%)`
              : compacted
                ? '37.0k / 128k tokens · 已释放 55.1k 历史冗余'
                : '92.1k / 128k tokens · 悬停色段查看明细'}
          </div>
        </div>

        <RoppoButton
          size="sm"
          variant={compacted ? 'secondary' : 'primary'}
          icon={
            compacted ? <RotateCcw size={12.5} /> : <Minimize2 size={12.5} />
          }
          onClick={() => setCompacted((c) => !c)}
        >
          {compacted ? '还原现场' : '压缩上下文'}
        </RoppoButton>
      </div>

      {/* Segmented Capsule Bar */}
      <div
        onMouseLeave={() => setHoveredSeg(null)}
        style={{
          height: 10,
          borderRadius: 999,
          background: '#F2F2F5',
          display: 'flex',
          overflow: 'hidden',
          gap: 2,
          padding: 1.5,
        }}
      >
        {segments.map((seg) => (
          <motion.div
            key={seg.key}
            onMouseEnter={() => setHoveredSeg(seg.key)}
            animate={{
              width: `${seg.pct}%`,
              opacity:
                hoveredSeg === null || hoveredSeg === seg.key ? 1 : 0.4,
            }}
            transition={ROPPO_SPRING_GLIDE}
            style={{
              height: '100%',
              borderRadius: 999,
              background: seg.color,
              cursor: 'pointer',
            }}
          />
        ))}
      </div>

      {/* Legend Pills */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
        {segments.map((seg) => (
          <div
            key={seg.key}
            onMouseEnter={() => setHoveredSeg(seg.key)}
            onMouseLeave={() => setHoveredSeg(null)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              fontSize: 11.4,
              color: '#5E5E68',
              cursor: 'pointer',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 99,
                background: seg.color,
              }}
            />
            <span>{seg.label}</span>
            <span
              style={{
                fontFamily: 'SF Mono, ui-monospace, monospace',
                color: '#8E8E96',
              }}
            >
              {seg.pct}%
            </span>
          </div>
        ))}
      </div>
    </div>
  );
};

/* ============================================================================
 * 3. RoppoMemoryAndConnectors — Memory Extraction + Heartbeat Routine + Connectors
 * ========================================================================== */
export const RoppoMemoryAndConnectors: React.FC = () => {
  const [candidatePending, setCandidatePending] = useState(true);
  const [memories, setMemories] = useState([
    'Slack 回复一律走原消息 thread_ts，避免刷屏主频道',
    '遇到 deploy / 生产数据库写入前必须先发 A/B 确认卡',
  ]);
  const [scheduleMode, setScheduleMode] = useState('event');
  const [connectors, setConnectors] = useState([
    { id: 'cn-1', name: 'Slack · #ai开发小分队', meta: 'SocketMode 已连接', on: true, icon: 'slack' },
    { id: 'cn-2', name: 'GitHub · Roppo', meta: '32 Issues 已同步', on: true, icon: 'github' },
    { id: 'cn-3', name: 'Google Calendar', meta: '今明两天无排期', on: true, icon: 'cal' },
  ]);

  const acceptCandidate = () => {
    setCandidatePending(false);
    setMemories((prev) => [
      '默认优先采用 @我 按需唤醒，关闭全量频道自动轮询以节省 Token',
      ...prev,
    ]);
  };

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(360px, 1fr))',
        gap: 14,
      }}
    >
      {/* Left: Memory Extraction & Pinned Memory Notes */}
      <div
        style={{
          border: '1px solid #ECECEF',
          borderRadius: 18,
          background: '#FFFFFF',
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 11,
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <span style={{ fontSize: 13, fontWeight: 600, color: '#161618' }}>
            长期记忆提炼与卡片库
          </span>
          <RoppoBadge tone="neutral">{memories.length} 条记忆</RoppoBadge>
        </div>

        <AnimatePresence initial={false}>
          {candidatePending && (
            <motion.div
              initial={{ opacity: 0, height: 0 }}
              animate={{ opacity: 1, height: 'auto' }}
              exit={{ opacity: 0, height: 0, scale: 0.96 }}
              transition={ROPPO_SPRING_GLIDE}
              style={{ overflow: 'hidden' }}
            >
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 14,
                  background: '#F6F8FF',
                  border: '1px solid #DCE7FF',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    fontSize: 11.8,
                    fontWeight: 600,
                    color: '#1D6FE2',
                  }}
                >
                  <Sparkles size={12.5} />
                  <span>从刚才的对话中捕捉到新偏好</span>
                </div>
                <p style={{ fontSize: 12.2, color: '#27272C', lineHeight: 1.48 }}>
                  「默认优先采用 @我 按需唤醒，关闭全量频道自动轮询以节省 Token」
                </p>
                <div style={{ display: 'flex', gap: 6 }}>
                  <RoppoButton
                    size="sm"
                    variant="primary"
                    icon={<BookmarkPlus size={12.5} />}
                    onClick={acceptCandidate}
                  >
                    存入记忆库
                  </RoppoButton>
                  <RoppoButton
                    size="sm"
                    variant="ghost"
                    onClick={() => setCandidatePending(false)}
                  >
                    忽略
                  </RoppoButton>
                </div>
              </div>
            </motion.div>
          )}
        </AnimatePresence>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <AnimatePresence initial={false}>
            {memories.map((m) => (
              <motion.div
                layout
                key={m}
                initial={{ opacity: 0, y: -6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.95 }}
                transition={ROPPO_SPRING_SNAPPY}
                style={{
                  padding: '8px 11px',
                  borderRadius: 12,
                  background: '#F8F8FA',
                  fontSize: 12.2,
                  color: '#3A3A42',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                }}
              >
                <span style={{ lineHeight: 1.45 }}>{m}</span>
                <button
                  type="button"
                  onClick={() =>
                    setMemories((prev) => prev.filter((item) => item !== m))
                  }
                  style={{ color: '#A0A0A8', flexShrink: 0 }}
                >
                  <Trash2 size={12.5} />
                </button>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      </div>

      {/* Right: Heartbeat Schedule + Connected Apps */}
      <div
        style={{
          border: '1px solid #ECECEF',
          borderRadius: 18,
          background: '#FFFFFF',
          padding: '14px 16px',
          display: 'flex',
          flexDirection: 'column',
          gap: 13,
        }}
      >
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: 8,
            }}
          >
            <span
              style={{
                fontSize: 13,
                fontWeight: 600,
                color: '#161618',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              <Clock size={13.5} color="#787880" />
              <span>心跳巡检与例行触发器</span>
            </span>
            <RoppoBadge tone="running" dot>
              就绪
            </RoppoBadge>
          </div>

          <RoppoSegmented
            id="heartbeat-freq"
            variant="track"
            value={scheduleMode}
            onChange={setScheduleMode}
            items={[
              { value: 'event', label: '仅事件唤醒' },
              { value: '30m', label: '每 30m 心跳' },
              { value: 'daily', label: '每日 19:00' },
            ]}
          />
        </div>

        <div
          style={{
            paddingTop: 10,
            borderTop: '1px solid #F2F2F5',
            display: 'flex',
            flexDirection: 'column',
            gap: 8,
          }}
        >
          <div style={{ fontSize: 11.5, color: '#8E8E96' }}>外部工具连接器</div>
          {connectors.map((cn) => (
            <div
              key={cn.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '6px 9px',
                borderRadius: 12,
                background: '#FAFAFC',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                {cn.icon === 'slack' && <MessageSquare size={14} color="#18181B" />}
                {cn.icon === 'github' && <Github size={14} color="#18181B" />}
                {cn.icon === 'cal' && <Calendar size={14} color="#18181B" />}
                <div>
                  <div style={{ fontSize: 12.3, fontWeight: 550, color: '#18181B' }}>
                    {cn.name}
                  </div>
                  <div style={{ fontSize: 10.8, color: cn.on ? '#16A34A' : '#9A9AA2' }}>
                    {cn.on ? cn.meta : '已断开连接'}
                  </div>
                </div>
              </div>

              <RoppoSwitch
                checked={cn.on}
                onChange={(next) =>
                  setConnectors((prev) =>
                    prev.map((item) =>
                      item.id === cn.id ? { ...item, on: next } : item
                    )
                  )
                }
              />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
