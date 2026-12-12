import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  LayoutGrid,
  Play,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { RoppoBotState } from '../engine/roppo-player.js';
import { BlobMascot } from './BlobMascot';
import {
  RoppoApprovalCard,
  RoppoBrowserAndTerminalCard,
  RoppoFileDiffCard,
  RoppoHandoffSequence,
  RoppoTaskTreeAndBranches,
  RoppoWorkInboxCard,
} from './agent/RoppoAgentExecutionUnits';
import {
  RoppoAgentComposer,
  RoppoMessageUnit,
  RoppoPlanChecklist,
  RoppoThinkingCard,
  RoppoToolTrace,
} from './agent/RoppoAgentStreamUnits';
import {
  RoppoContextInspector,
  RoppoDeliveryArtifacts,
  RoppoMemoryAndConnectors,
} from './agent/RoppoAgentSystemUnits';
import { RoppoToastItem, RoppoToastViewport } from './ui/RoppoOverlays';
import {
  ROPPO_SPRING_GLIDE,
  ROPPO_SPRING_SNAPPY,
  RoppoButton,
} from './ui/RoppoPrimitives';

export type AppViewMode = 'agent' | 'components' | 'workspace';

interface RoppoAgentShowcaseProps {
  onChangeView: (mode: AppViewMode) => void;
  slowMotion: boolean;
  onToggleSlowMotion: () => void;
}

const AGENT_SECTIONS = [
  { id: 'live-run', label: '实战执行流回放', sub: 'Live Agent Turn Stream' },
  { id: 'stream', label: '输入器与消息交互', sub: 'Composer & Float Toolbar' },
  { id: 'reasoning', label: '思考、工具链与计划', sub: 'Thinking, Tools & Plan' },
  { id: 'decisions', label: '权限门禁与收件箱', sub: 'Approvals & Triage Inbox' },
  { id: 'multiagent', label: '多智能体交接与分支', sub: 'Handoff, Tree & Branches' },
  { id: 'workbench', label: '代码对比、浏览器与终端', sub: 'Diff, Browser & Terminal' },
  { id: 'system', label: '产物、上下文与记忆', sub: 'Files, Context & Memory' },
];

const ModuleCard: React.FC<{
  title: string;
  tag?: string;
  children: React.ReactNode;
  fullWidth?: boolean;
}> = ({ title, tag, children, fullWidth = false }) => (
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
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
      }}
    >
      <span style={{ fontSize: 13.5, fontWeight: 600, color: '#161618' }}>
        {title}
      </span>
      {tag && (
        <span
          style={{
            fontSize: 11,
            padding: '2px 7.5px',
            borderRadius: 999,
            background: '#F4F4F6',
            color: '#787880',
            fontFamily: 'SF Mono, ui-monospace, monospace',
          }}
        >
          {tag}
        </span>
      )}
    </div>
    <div>{children}</div>
  </div>
);

const GroupHeading: React.FC<{
  id: string;
  code: string;
  title: string;
  description: string;
}> = ({ id, code, title, description }) => (
  <div
    id={`agent-sec-${id}`}
    style={{
      paddingTop: 8,
      marginBottom: 14,
      display: 'flex',
      flexDirection: 'column',
      gap: 4,
    }}
  >
    <span
      style={{
        fontSize: 11,
        fontWeight: 600,
        letterSpacing: '0.06em',
        color: '#9A9AA2',
        fontFamily: 'SF Mono, ui-monospace, monospace',
      }}
    >
      {code}
    </span>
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
    <p style={{ fontSize: 13, color: '#6E6E77', lineHeight: 1.5 }}>{description}</p>
  </div>
);

export const RoppoAgentShowcase: React.FC<RoppoAgentShowcaseProps> = ({
  onChangeView,
  slowMotion,
  onToggleSlowMotion,
}) => {
  const [activeSec, setActiveSec] = useState('live-run');
  const [filterText, setFilterText] = useState('');
  const [toasts, setToasts] = useState<RoppoToastItem[]>([]);

  // Live replay state (`0..5` steps visible, default `5` = all visible so page loads rich & complete!)
  const [replayStep, setReplayStep] = useState<number>(5);
  const [replaying, setReplaying] = useState<boolean>(false);
  const timersRef = useRef<number[]>([]);

  const clearReplayTimers = () => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  };

  useEffect(() => () => clearReplayTimers(), []);

  const startLiveReplay = () => {
    clearReplayTimers();
    const scale = slowMotion ? 2.4 : 1;
    setReplaying(true);
    setReplayStep(1);

    const schedule = [
      { step: 2, at: 750 * scale },
      { step: 3, at: 1550 * scale },
      { step: 4, at: 2350 * scale },
      { step: 5, at: 3150 * scale },
    ];

    schedule.forEach(({ step, at }) => {
      const tid = window.setTimeout(() => {
        setReplayStep(step);
        if (step === 5) setReplaying(false);
      }, at);
      timersRef.current.push(tid);
    });
  };

  const liveBotState: RoppoBotState = !replaying
    ? 'working'
    : replayStep === 1
      ? 'thinking'
      : replayStep === 2
        ? 'radar'
        : replayStep === 3
          ? 'coding'
          : replayStep === 4
            ? 'writing'
            : 'celebrate';

  const pushToast = (t: Omit<RoppoToastItem, 'id'>) => {
    const id = `at-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [...prev, { ...t, id }]);
  };

  const jumpTo = (id: string) => {
    setActiveSec(id);
    document
      .getElementById(`agent-sec-${id}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const filteredSecs = AGENT_SECTIONS.filter(
    (s) =>
      !filterText.trim() ||
      s.label.toLowerCase().includes(filterText.toLowerCase()) ||
      s.sub.toLowerCase().includes(filterText.toLowerCase())
  );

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
      {/* Left Navigation Rail */}
      <aside
        style={{
          width: 232,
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
        {/* Top 3-Way Mode Switcher: Agent | 基础 UI | 工作台 */}
        <div style={{ padding: '12px 10px 8px' }}>
          <div
            style={{
              padding: 3,
              borderRadius: 999,
              background: '#EAEAEF',
              display: 'grid',
              gridTemplateColumns: '1.15fr 1fr 1fr',
              gap: 2,
            }}
          >
            <button
              type="button"
              style={{
                padding: '5px 0',
                borderRadius: 999,
                fontSize: 11.8,
                fontWeight: 600,
                color: '#161618',
                background: '#FFFFFF',
                boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
              }}
            >
              Agent 组件
            </button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={() => onChangeView('components')}
              style={{
                padding: '5px 0',
                borderRadius: 999,
                fontSize: 11.8,
                fontWeight: 500,
                color: '#63636B',
              }}
            >
              基础 UI
            </motion.button>
            <motion.button
              type="button"
              whileTap={{ scale: 0.95 }}
              onClick={() => onChangeView('workspace')}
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

        {/* Living 3D Mascot synced to Replay & Proximity Mouse Gaze */}
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            padding: '6px 12px 12px',
          }}
        >
          <BlobMascot
            variant="slack-manager"
            size={46}
            state={liveBotState}
            slowMotion={slowMotion}
            enableClickPoke
          />
          <span
            style={{
              marginTop: 7,
              fontSize: 13,
              fontWeight: 600,
              color: '#161618',
            }}
          >
            Roppo Agent Kit
          </span>
          <span style={{ fontSize: 11.2, color: '#8E8E96', marginTop: 1 }}>
            全套智能体对话组件重构
          </span>
        </div>

        {/* Section Filter */}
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
              value={filterText}
              onChange={(e) => setFilterText(e.target.value)}
              placeholder="筛选 Agent 组件..."
              style={{ flex: 1, fontSize: 12, color: '#18181B' }}
            />
            {filterText && (
              <button
                type="button"
                onClick={() => setFilterText('')}
                style={{ color: '#8E8E96' }}
              >
                <X size={11.5} />
              </button>
            )}
          </div>
        </div>

        {/* TOC */}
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
          {filteredSecs.map((sec) => {
            const active = activeSec === sec.id;
            return (
              <motion.button
                key={sec.id}
                type="button"
                whileTap={{ scale: 0.985 }}
                onClick={() => jumpTo(sec.id)}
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
                    layoutId="agentkit-sidebar-pill"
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
                  {sec.label}
                </span>
                <span
                  style={{
                    position: 'relative',
                    zIndex: 1,
                    fontSize: 10.8,
                    color: active ? '#63636B' : '#94949C',
                  }}
                >
                  {sec.sub}
                </span>
              </motion.button>
            );
          })}
        </div>

        {/* Bottom Slow-Motion Physics Switch */}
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
            弹簧慢放审视
          </span>
          <motion.button
            type="button"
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

      {/* Main White Canvas */}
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
        {/* Top Frosted Scroll Mask */}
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

        {/* Top Floating Identity Pill */}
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
              padding: '6px 15px 6px 9px',
              borderRadius: 999,
              background: 'var(--bg-pill)',
              backdropFilter: 'blur(14px)',
              WebkitBackdropFilter: 'blur(14px)',
              border: '1px solid rgba(0,0,0,0.04)',
            }}
          >
            <BlobMascot
              variant="harness-audit"
              size={18}
              state={liveBotState}
              slowMotion={slowMotion}
            />
            <span style={{ fontSize: 12.8, fontWeight: 600, color: '#161618' }}>
              Roppo Bot · Agent 组件系统
            </span>
          </div>
        </div>

        {/* Top-Right Replay & Workspace Switch */}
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
            type="button"
            whileHover={{ scale: 1.03, backgroundColor: '#EAEAEF' }}
            whileTap={{ scale: 0.95 }}
            onClick={startLiveReplay}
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
              color: '#18181B',
            }}
          >
            {replaying ? <RotateCcw size={12.5} /> : <Play size={12} fill="#18181B" />}
            <span>{replaying ? '正在推演...' : '回放执行流'}</span>
          </motion.button>

          <motion.button
            type="button"
            whileHover={{ scale: 1.03 }}
            whileTap={{ scale: 0.95 }}
            onClick={() => onChangeView('workspace')}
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
            进入聊天工作台
          </motion.button>
        </div>

        {/* Scrollable Content */}
        <div
          className="clean-scroll"
          style={{ flex: 1, overflowY: 'auto', width: '100%' }}
        >
          <div
            style={{
              maxWidth: 960,
              margin: '0 auto',
              padding: '64px 36px 120px',
              display: 'flex',
              flexDirection: 'column',
              gap: 44,
            }}
          >
            {/* ==================== 00. LIVE END-TO-END STREAM ==================== */}
            <section>
              <GroupHeading
                id="live-run"
                code="00 / END-TO-END AGENT CONVERSATION TURN"
                title="实战执行流回放（一镜到底组合预览）"
                description="把思考折叠条、工具轨迹、代码补丁、权限确认门禁与结论气泡放进真实的无头像极简对话泳道中，点击右上角可重新播放动态生长过程。"
              />
              <div
                style={{
                  border: '1px solid #ECECEF',
                  borderRadius: 22,
                  background: '#FFFFFF',
                  padding: '22px 26px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  boxShadow: '0 2px 12px rgba(0,0,0,0.02)',
                }}
              >
                {/* Header bar inside sandbox */}
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    paddingBottom: 12,
                    borderBottom: '1px solid #F3F3F6',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <BlobMascot
                      variant="slack-manager"
                      size={22}
                      state={liveBotState}
                      slowMotion={slowMotion}
                    />
                    <span style={{ fontSize: 12.8, fontWeight: 600 }}>
                      Slack 经理 · 单轮多步执行现场
                    </span>
                  </div>
                  <RoppoButton
                    size="sm"
                    variant="secondary"
                    icon={<Play size={11.5} fill="#18181B" />}
                    onClick={startLiveReplay}
                  >
                    重新播放执行流
                  </RoppoButton>
                </div>

                {/* User Prompt Bubble (Right-aligned Ink Capsule) */}
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 4 }}>
                  <div
                    className="user-bubble"
                    style={{
                      maxWidth: 510,
                      background: 'var(--bg-user-bubble)',
                      color: '#FFFFFF',
                      padding: '8px 14px',
                      borderRadius: 18,
                      fontSize: 13,
                      lineHeight: 1.5,
                    }}
                  >
                    帮我把 <span className="inline-token">#ai开发小分队</span> 里 Lương Tú 的点名监听配好，顺便把监听过滤补丁写出来发我确认。
                  </div>
                </div>

                {/* Step 1: Thinking */}
                <AnimatePresence>
                  {replayStep >= 1 && (
                    <motion.div
                      key="st-1"
                      initial={{ opacity: 0, y: 8 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={ROPPO_SPRING_SNAPPY}
                    >
                      <RoppoThinkingCard active={replaying && replayStep === 1} />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Step 2: Tool Trace */}
                <AnimatePresence>
                  {replayStep >= 2 && (
                    <motion.div
                      key="st-2"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={ROPPO_SPRING_SNAPPY}
                    >
                      <RoppoToolTrace />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Step 3: Approval Gate */}
                <AnimatePresence>
                  {replayStep >= 3 && (
                    <motion.div
                      key="st-3"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={ROPPO_SPRING_SNAPPY}
                    >
                      <RoppoApprovalCard
                        onDecision={(d) =>
                          pushToast({
                            tone: d === 'deny' ? 'danger' : 'bot',
                            botVariant: 'slack-manager',
                            title:
                              d === 'deny'
                                ? '已拦截监听挂载'
                                : 'Slack 经理已挂载 @manager 监听',
                          })
                        }
                      />
                    </motion.div>
                  )}
                </AnimatePresence>

                {/* Step 4 & 5: Final Message Bubble with Inline Citation & Hover Float Bar */}
                <AnimatePresence>
                  {replayStep >= 5 && (
                    <motion.div
                      key="st-5"
                      initial={{ opacity: 0, y: 10 }}
                      animate={{ opacity: 1, y: 0 }}
                      transition={ROPPO_SPRING_SNAPPY}
                    >
                      <RoppoMessageUnit
                        onBranch={() =>
                          pushToast({
                            tone: 'default',
                            title: '已从当前节点拉出对话分支 branch-B',
                          })
                        }
                        onRetry={startLiveReplay}
                      />
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </section>

            {/* ==================== 01. COMPOSER & MESSAGE ==================== */}
            <section>
              <GroupHeading
                id="stream"
                code="01 / COMPOSER, SLASH COMMANDS, @REFS & MESSAGE TOOLBAR"
                title="输入器与消息交互单元"
                description="重构自 chat 页面的多模态输入器与消息交互条：支持 / 斜杠指令菜单、@ 上下文结晶胶囊、附件托盘、模型档位切换，以及气泡悬停微工具条。"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <ModuleCard
                  fullWidth
                  title="全功能悬浮输入器（点击「/ 指令」或「@ 引用」，输入文字观察右下语音波形旋转变为发送箭头）"
                  tag="RoppoAgentComposer"
                >
                  <RoppoAgentComposer
                    onSend={({ text, refs }) =>
                      pushToast({
                        tone: 'bot',
                        botVariant: 'slack-manager',
                        title: `已发送：${text.slice(0, 24)}`,
                        description:
                          refs.length > 0 ? `附带引用 ${refs.join(' ')}` : undefined,
                      })
                    }
                  />
                </ModuleCard>

                <ModuleCard
                  fullWidth
                  title="对话消息单元（悬停代码胶囊看源码浮窗，悬停气泡底边浮出极简操作条）"
                  tag="RoppoMessageUnit"
                >
                  <RoppoMessageUnit
                    onBranch={() =>
                      pushToast({
                        tone: 'default',
                        title: '已从该消息创建新分支',
                      })
                    }
                    onRetry={() =>
                      pushToast({
                        tone: 'bot',
                        botVariant: 'slack-manager',
                        title: '正在重新生成当前回复...',
                      })
                    }
                  />
                </ModuleCard>
              </div>
            </section>

            {/* ==================== 02. THINKING, TOOLS & PLAN ==================== */}
            <section>
              <GroupHeading
                id="reasoning"
                code="02 / THINKING STREAM, TOOL TRACE & PLAN CHECKLIST"
                title="思考推演、工具轨迹与计划清单"
                description="把繁杂的执行日志降噪为按需展开的单色胶囊与极细左竖线时间轴。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(410px, 1fr))',
                  gap: 14,
                }}
              >
                <ModuleCard title="折叠推理胶囊 & 多工具执行轨迹" tag="Thinking + ToolTrace">
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                    <RoppoThinkingCard defaultExpanded />
                    <RoppoToolTrace />
                  </div>
                </ModuleCard>

                <ModuleCard title="实时步骤计划与进度清单（点击行切换完成态）" tag="RoppoPlanChecklist">
                  <RoppoPlanChecklist />
                </ModuleCard>
              </div>
            </section>

            {/* ==================== 03. APPROVALS & WORK INBOX ==================== */}
            <section>
              <GroupHeading
                id="decisions"
                code="03 / WORKFLOW APPROVAL GATE & MULTI-BOT TRIAGE INBOX"
                title="权限审批门禁与分身收件箱"
                description="高危动作选定后原地收敛为单行回执，不占屏；多智能体阻塞问题统一汇入轻量 A/B 拍板收件箱。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(410px, 1fr))',
                  gap: 14,
                }}
              >
                <ModuleCard title="选定即收敛的权限门禁卡（授权后可点重审回放）" tag="RoppoApprovalCard">
                  <RoppoApprovalCard />
                </ModuleCard>

                <ModuleCard title="多分身待拍板收件箱（点击 A/B 体验滑出消隐）" tag="RoppoWorkInboxCard">
                  <RoppoWorkInboxCard />
                </ModuleCard>
              </div>
            </section>

            {/* ==================== 04. MULTI-AGENT, TREE & BRANCHES ==================== */}
            <section>
              <GroupHeading
                id="multiagent"
                code="04 / ROUTER HANDOFF, TASK TREE & CHECKPOINT BRANCHES"
                title="多智能体交接、任务树与检查点分支"
                description="主理人 Alex 路由派单流、并行子任务分解树，以及可随时回溯的时间轴快照与分支切换器。"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <ModuleCard
                  fullWidth
                  title="主理人路由与分身交接序列（点击右侧不同分身切换查看交接指令）"
                  tag="RoppoHandoffSequence"
                >
                  <RoppoHandoffSequence slowMotion={slowMotion} />
                </ModuleCard>

                <ModuleCard
                  fullWidth
                  title="检查点分支切换器 & 并行子任务树"
                  tag="RoppoTaskTreeAndBranches"
                >
                  <RoppoTaskTreeAndBranches />
                </ModuleCard>
              </div>
            </section>

            {/* ==================== 05. DIFF, BROWSER & TERMINAL ==================== */}
            <section>
              <GroupHeading
                id="workbench"
                code="05 / FILE DIFF REVIEW, EMBEDDED BROWSER & SANDBOX TERMINAL"
                title="代码变更对比、内嵌浏览器与沙盒终端"
                description="子分身产出的代码补丁、带实时游走光标的内嵌浏览器视口，以及云端沙盒终端面板。"
              />
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(410px, 1fr))',
                  gap: 14,
                }}
              >
                <ModuleCard title="分身代码变更审查卡（支持仅看新增与采纳反馈）" tag="RoppoFileDiffCard">
                  <RoppoFileDiffCard />
                </ModuleCard>

                <ModuleCard title="内嵌 Agent 浏览器与沙盒终端工作台" tag="Browser + Terminal">
                  <RoppoBrowserAndTerminalCard />
                </ModuleCard>
              </div>
            </section>

            {/* ==================== 06. ARTIFACTS, CONTEXT & MEMORY ==================== */}
            <section>
              <GroupHeading
                id="system"
                code="06 / DELIVERY ARTIFACTS, CONTEXT COMPACTOR, MEMORY & HEARTBEAT"
                title="交付产物、上下文窗口、长期记忆与连接器"
                description="交付文件卡片支持原地展开文档工作台；单色分段条直观呈现上下文 Token 构成并支持一键 /compact 压缩。"
              />
              <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                <ModuleCard
                  fullWidth
                  title="交付产物卡片与内联文档预览工作台（点击不同文件切换预览）"
                  tag="RoppoDeliveryArtifacts"
                >
                  <RoppoDeliveryArtifacts />
                </ModuleCard>

                <ModuleCard
                  fullWidth
                  title="上下文 Token 占用分析与一键压缩器（悬停色段看明细，点击压缩观察弹簧回缩）"
                  tag="RoppoContextInspector"
                >
                  <RoppoContextInspector />
                </ModuleCard>

                <RoppoMemoryAndConnectors />
              </div>
            </section>
          </div>
        </div>
      </main>

      <RoppoToastViewport
        toasts={toasts}
        onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))}
      />
    </div>
  );
};
