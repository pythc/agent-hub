import { useConnectors } from '../live/connectors';
import { useWorkspaceData } from '../live/WorkspaceData';
import React, { useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  CalendarClock,
  Check,
  FolderOpen,
  GitBranch,
  Keyboard,
  Play,
  Plug,
  Plus,
  RefreshCw,
  Settings,
  Sparkles,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react';
import {
  CHAT_SKILLS,
  ChatSkillItem,
  ConnectorItem,
  DIRECT_PROJECTS,
  DirectProject,
  ScheduledTaskItem,
  SendShortcutMode,
} from '../data/harness';
import { GROK_SPRING_SNAPPY } from './ui/GrokPrimitives';

export type SidebarModalKind =
  | null
  | 'projects'
  | 'schedules'
  | 'skills'
  | 'connectors'
  | 'settings';

interface WorkspaceModalsProps {
  openModal: SidebarModalKind;
  onClose: () => void;
  onSelectProject: (project: DirectProject) => void;
  schedules: ScheduledTaskItem[];
  onToggleSchedule: (id: string) => void;
  onRunScheduleNow: (id: string) => void;
  onAddSchedule: (title: string, cron: string, target: string) => void;
  onChooseTeamTemplate: () => void;
  activeSkill: ChatSkillItem | null;
  onActivateSkill: (skill: ChatSkillItem) => void;
  connectors: ConnectorItem[];
  onToggleConnector: (id: string) => void;
  sendShortcut: SendShortcutMode;
  onChangeSendShortcut: (mode: SendShortcutMode) => void;
  autoExpandDiff: boolean;
  onToggleAutoExpandDiff: () => void;
  renameTarget: { id: string; title: string } | null;
  onCloseRename: () => void;
  onConfirmRename: (id: string, nextTitle: string) => void;
  deleteTarget: { id: string; title: string } | null;
  onCloseDelete: () => void;
  onConfirmDelete: (id: string) => void;
}

export const WorkspaceModals: React.FC<WorkspaceModalsProps> = ({
  openModal,
  onClose,
  onSelectProject,
  schedules,
  onToggleSchedule,
  onRunScheduleNow,
  onAddSchedule,
  onChooseTeamTemplate,
  activeSkill,
  onActivateSkill,
  connectors,
  onToggleConnector,
  sendShortcut,
  onChangeSendShortcut,
  autoExpandDiff,
  onToggleAutoExpandDiff,
  renameTarget,
  onCloseRename,
  onConfirmRename,
  deleteTarget,
  onCloseDelete,
  onConfirmDelete,
}) => {
  const [newSchedTitle, setNewSchedTitle] = useState('');
  const [newSchedCron, setNewSchedCron] = useState('每天 18:00');
  const [testingConnectorId, setTestingConnectorId] = useState<string | null>(
    null
  );
  const [renameDraft, setRenameDraft] = useState('');
  const live = useWorkspaceData();
  const inventory = useConnectors(!!live && openModal === 'connectors', connectors, live?.report);
  const reportConnection = (error: unknown) => live?.report(error instanceof Error ? error.message : String(error));
  const testTimerRef = React.useRef<number | null>(null);

  React.useEffect(() => {
    if (renameTarget) setRenameDraft(renameTarget.title);
  }, [renameTarget]);

  const anyOpen = openModal !== null || renameTarget !== null || deleteTarget !== null;

  const handleBackdropClose = () => {
    if (openModal) onClose();
    if (renameTarget) onCloseRename();
    if (deleteTarget) onCloseDelete();
  };

  React.useEffect(() => {
    if (!anyOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleBackdropClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  React.useEffect(
    () => () => {
      if (testTimerRef.current !== null) {
        window.clearTimeout(testTimerRef.current);
      }
    },
    []
  );

  return (
    <AnimatePresence>
      {anyOpen && (
        <motion.div
          key="workspace-modal-backdrop"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16 }}
          onClick={handleBackdropClose}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 18, 0.28)',
            backdropFilter: 'blur(5px)',
            WebkitBackdropFilter: 'blur(5px)',
            zIndex: 130,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
          }}
        >
          {/* 1. Open Existing Project */}
          {openModal === 'projects' && (
            <ModalShell
              icon={<FolderOpen size={16} />}
              title="打开已有项目"
              subtitle="选择一个本地工作区目录，立即开启关联该项目的编程线程"
              onClose={onClose}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {(live?.projects ?? DIRECT_PROJECTS).map((project) => (
                  <motion.button
                    key={project.id}
                    type="button"
                    whileHover={{ y: -1, backgroundColor: '#F7F7F5' }}
                    whileTap={{ scale: 0.99 }}
                    onClick={() => {
                      onSelectProject(project);
                      onClose();
                    }}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      padding: '11px 13px',
                      borderRadius: 14,
                      border: '1px solid #EAEAEF',
                      background: '#FFFFFF',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{ display: 'flex', alignItems: 'center', gap: 8 }}
                      >
                        <strong
                          style={{
                            fontSize: 13.5,
                            color: '#18181B',
                            fontWeight: 600,
                          }}
                        >
                          {project.label}
                        </strong>
                        <span
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 3,
                            fontSize: 11,
                            color: '#6E6E77',
                            background: '#F2F2F5',
                            padding: '1px 7px',
                            borderRadius: 999,
                          }}
                        >
                          <GitBranch size={10} />
                          {project.branch}
                        </span>
                      </div>
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 500,
                          padding: '2px 8px',
                          borderRadius: 999,
                          background:
                            project.sandbox === 'workspace-write'
                              ? '#ECFDF5'
                              : '#F4F4F6',
                          color:
                            project.sandbox === 'workspace-write'
                              ? '#047857'
                              : '#6E6E77',
                        }}
                      >
                        {project.sandbox === 'workspace-write' ? '可写' : '只读'}
                      </span>
                    </div>
                    <span
                      style={{
                        fontSize: 11.5,
                        color: '#8E8E95',
                        fontFamily:
                          'ui-monospace, SFMono-Regular, Menlo, monospace',
                      }}
                    >
                      {project.cwd}
                    </span>
                  </motion.button>
                ))}
              </div>
            </ModalShell>
          )}

          {/* 2. Scheduled Tasks */}
          {openModal === 'schedules' && (
            <ModalShell
              icon={<CalendarClock size={16} />}
              title="定时任务"
              subtitle="配置 Roppo 自动唤醒的定时巡检与汇总任务，空闲期零 Token 消耗"
              onClose={onClose}
              width={520}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {schedules.map((item) => (
                  <div
                    key={item.id}
                    style={{
                      padding: '11px 13px',
                      borderRadius: 14,
                      border: '1px solid #EAEAEF',
                      background: item.enabled ? '#FFFFFF' : '#FAFAFB',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 10,
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div
                        style={{
                          fontSize: 13.5,
                          fontWeight: 600,
                          color: '#18181B',
                        }}
                      >
                        {item.title}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: '#7A7A84',
                          marginTop: 2,
                        }}
                      >
                        {item.cron} · {item.target} · {item.lastRun}
                      </div>
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        flexShrink: 0,
                      }}
                    >
                      <motion.button
                        type="button"
                        whileHover={{ backgroundColor: '#EFEFF2' }}
                        whileTap={{ scale: 0.94 }}
                        onClick={() => onRunScheduleNow(item.id)}
                        title="立即试跑一次"
                        style={{
                          height: 27,
                          padding: '0 9px',
                          borderRadius: 999,
                          border: '1px solid #E5E5EA',
                          fontSize: 11.5,
                          color: '#3F3F46',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          background: '#FFFFFF',
                        }}
                      >
                        <Play size={11} />
                        试跑
                      </motion.button>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={item.enabled}
                        onClick={() => onToggleSchedule(item.id)}
                        style={{
                          width: 36,
                          height: 20,
                          borderRadius: 999,
                          background: item.enabled ? '#18181B' : '#E2E2E7',
                          padding: 2,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: item.enabled
                            ? 'flex-end'
                            : 'flex-start',
                          transition: 'background-color 180ms ease',
                        }}
                      >
                        <motion.span
                          layout
                          transition={GROK_SPRING_SNAPPY}
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 999,
                            background: '#FFFFFF',
                            boxShadow: '0 1px 2px rgba(0,0,0,0.16)',
                          }}
                        />
                      </button>
                    </div>
                  </div>
                ))}

                {/* Add new schedule quick bar */}
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (!newSchedTitle.trim()) return;
                    onAddSchedule(
                      newSchedTitle.trim(),
                      newSchedCron.trim() || '每天 18:00',
                      '主会话 · Roppo'
                    );
                    setNewSchedTitle('');
                  }}
                  style={{
                    marginTop: 6,
                    padding: 10,
                    borderRadius: 14,
                    background: '#F7F7F5',
                    border: '1px solid #EAEAEF',
                    display: 'flex',
                    gap: 8,
                    alignItems: 'center',
                  }}
                >
                  <input
                    value={newSchedTitle}
                    onChange={(e) => setNewSchedTitle(e.target.value)}
                    placeholder="新建定时任务名称，如：晚间 PR 汇总..."
                    style={{
                      flex: 1,
                      fontSize: 12.5,
                      padding: '6px 10px',
                      borderRadius: 9,
                      background: '#FFFFFF',
                      border: '1px solid #E5E5EA',
                      color: '#18181B',
                    }}
                  />
                  <input
                    value={newSchedCron}
                    onChange={(e) => setNewSchedCron(e.target.value)}
                    style={{
                      width: 96,
                      fontSize: 12,
                      padding: '6px 8px',
                      borderRadius: 9,
                      background: '#FFFFFF',
                      border: '1px solid #E5E5EA',
                      color: '#52525B',
                    }}
                  />
                  <motion.button
                    type="submit"
                    whileTap={{ scale: 0.95 }}
                    style={{
                      height: 30,
                      padding: '0 12px',
                      borderRadius: 999,
                      background: '#18181B',
                      color: '#FFFFFF',
                      fontSize: 12,
                      fontWeight: 500,
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                    }}
                  >
                    <Plus size={13} />
                    添加
                  </motion.button>
                </form>
              </div>
            </ModalShell>
          )}

          {/* 3. Skills & Templates */}
          {openModal === 'skills' && (
            <ModalShell
              icon={<Sparkles size={16} />}
              title="技能与模板"
              subtitle="团队模板用于新普通会话的第一条消息。技能可通过输入框斜杠菜单挂载。"
              onClose={onClose}
              width={520}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <button
                  type="button"
                  onClick={onChooseTeamTemplate}
                  disabled={live?.readingTeam}
                  style={{ display: 'flex', alignItems: 'center', gap: 8, textAlign: 'left',
                    padding: '11px 13px', background: '#F7F7F9', borderRadius: 14,
                    border: '1px solid #EAEAEF', fontSize: 13, color: '#18181B' }}
                >
                  <UsersRound size={15} />
                  <span>{live?.teamDraft ? '更换团队模板' : '加载团队模板'}</span>
                  <span style={{ marginLeft: 'auto', color: '#71717A', fontSize: 11.5 }}>
                    {live?.teamDraft?.name ?? 'YAML / JSON'}
                  </span>
                </button>
                {(live?.skills ?? CHAT_SKILLS).map((skill) => {
                  const isActive = activeSkill?.id === skill.id;
                  return (
                    <div
                      key={skill.id}
                      style={{
                        padding: '11px 13px',
                        borderRadius: 14,
                        border: isActive
                          ? '1px solid #18181B'
                          : '1px solid #EAEAEF',
                        background: isActive ? '#F5F5F7' : '#FFFFFF',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 12,
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 8,
                          }}
                        >
                          <strong
                            style={{
                              fontSize: 13.5,
                              color: '#18181B',
                              fontFamily:
                                'ui-monospace, SFMono-Regular, Menlo, monospace',
                            }}
                          >
                            /{skill.name}
                          </strong>
                          <span
                            style={{
                              fontSize: 10.5,
                              padding: '1px 7px',
                              borderRadius: 999,
                              background: '#F2F2F5',
                              color: '#6E6E77',
                            }}
                          >
                            {skill.source}
                          </span>
                        </div>
                        <div
                          style={{
                            fontSize: 12,
                            color: '#6E6E77',
                            marginTop: 3,
                          }}
                        >
                          {skill.description}
                        </div>
                      </div>
                      <motion.button
                        type="button"
                        whileTap={{ scale: 0.95 }}
                        onClick={() => {
                          onActivateSkill(skill);
                          onClose();
                        }}
                        style={{
                          height: 29,
                          padding: '0 12px',
                          borderRadius: 999,
                          background: isActive ? '#2563EB' : '#18181B',
                          color: '#FFFFFF',
                          fontSize: 12,
                          fontWeight: 500,
                          flexShrink: 0,
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                        }}
                      >
                        {isActive && <Check size={12} />}
                        {isActive ? '已挂载' : '使用'}
                      </motion.button>
                    </div>
                  );
                })}
              </div>
            </ModalShell>
          )}

          {/* 4. Connectors & Tools */}
          {openModal === 'connectors' && (
            <ModalShell
              icon={<Plug size={16} />}
              title="连接与工具"
              subtitle="管理 MCP 服务、代码仓库与团队通讯工具连接状态"
              onClose={onClose}
              width={520}
            >
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: 10,
                }}
              >
                {(live ? inventory.connectors : connectors).map((c) => {
                  const testing = (live ? inventory.testing : testingConnectorId) === c.id;
                  return (
                    <div
                      key={c.id}
                      style={{
                        padding: '12px 13px',
                        borderRadius: 14,
                        border: '1px solid #EAEAEF',
                        background: c.connected ? '#FFFFFF' : '#FAFAFB',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                        }}
                      >
                        <div>
                          <div
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              color: '#18181B',
                            }}
                          >
                            {c.name}
                          </div>
                          <div style={{ fontSize: 11, color: '#8E8E95' }}>
                            {c.category}
                          </div>
                        </div>
                        <span
                          style={{
                            width: 8,
                            height: 8,
                            borderRadius: 999,
                            background: c.connected ? '#10B981' : '#D4D4D8',
                          }}
                        />
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: '#6E6E77',
                          minHeight: 16,
                        }}
                      >
                        {testing
                          ? '正在探测延迟...'
                          : c.connected
                            ? [c.statusText, c.latencyMs ? c.latencyMs + 'ms' : ''].filter(Boolean).join(' · ')
                            : '未连接'}
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <motion.button
                          type="button"
                          whileTap={{ scale: 0.96 }}
                          onClick={() => live ? void inventory.toggle(c.id).catch(reportConnection) : onToggleConnector(c.id)}
                          style={{
                            flex: 1,
                            height: 27,
                            borderRadius: 999,
                            border: '1px solid #E5E5EA',
                            background: c.connected ? '#F4F4F6' : '#18181B',
                            color: c.connected ? '#3F3F46' : '#FFFFFF',
                            fontSize: 11.5,
                            fontWeight: 500,
                          }}
                        >
                          {c.connected ? '断开' : '连接'}
                        </motion.button>
                        {c.connected && (
                          <motion.button
                            type="button"
                            whileTap={{ scale: 0.94 }}
                            onClick={() => {
                              if (live) {
                                void inventory.test(c.id).catch(reportConnection);
                                return;
                              }
                              setTestingConnectorId(c.id);
                              if (testTimerRef.current !== null) {
                                window.clearTimeout(testTimerRef.current);
                              }
                              testTimerRef.current = window.setTimeout(() => {
                                setTestingConnectorId(null);
                                testTimerRef.current = null;
                              }, 600);
                            }}
                            title="测试连接"
                            style={{
                              width: 27,
                              height: 27,
                              borderRadius: 999,
                              border: '1px solid #E5E5EA',
                              background: '#FFFFFF',
                              color: '#52525B',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                            }}
                          >
                            <RefreshCw
                              size={12}
                              className={testing ? 'animate-spin' : undefined}
                            />
                          </motion.button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </ModalShell>
          )}

          {/* 5. Settings */}
          {openModal === 'settings' && (
            <ModalShell
              icon={<Settings size={16} />}
              title="通用设置"
              subtitle="配置对话快捷键与文件改动显示偏好"
              onClose={onClose}
              width={460}
            >
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                <div
                  style={{
                    padding: '12px 14px',
                    borderRadius: 14,
                    border: '1px solid #EAEAEF',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 12,
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 13.5,
                        fontWeight: 600,
                        color: '#18181B',
                        display: 'flex',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <Keyboard size={14} />
                      发送消息快捷键
                    </div>
                    <div style={{ fontSize: 11.5, color: '#7A7A84', marginTop: 2 }}>
                      选择回车直接发送或使用 ⌘+Enter 发送
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'inline-flex',
                      background: '#F3F3F5',
                      borderRadius: 999,
                      padding: 2,
                    }}
                  >
                    {(
                      [
                        { id: 'enter', label: 'Enter' },
                        { id: 'mod-enter', label: '⌘+Enter' },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onChangeSendShortcut(opt.id)}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 999,
                          fontSize: 11.5,
                          fontWeight: 500,
                          background:
                            sendShortcut === opt.id ? '#FFFFFF' : 'transparent',
                          color:
                            sendShortcut === opt.id ? '#18181B' : '#7A7A84',
                          boxShadow:
                            sendShortcut === opt.id
                              ? '0 1px 3px rgba(0,0,0,0.08)'
                              : 'none',
                        }}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <SettingSwitchRow
                  title="自动展开文件改动卡片"
                  desc="在对话流中直接展示行级 Diff 变更明细"
                  checked={autoExpandDiff}
                  onToggle={onToggleAutoExpandDiff}
                />
              </div>
            </ModalShell>
          )}

          {/* 6. Rename Assistant Dialog */}
          {renameTarget && (
            <ModalShell
              title="重命名会话"
              onClose={onCloseRename}
              width={400}
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!renameDraft.trim()) return;
                  onConfirmRename(renameTarget.id, renameDraft.trim());
                  onCloseRename();
                }}
                style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
              >
                <input
                  autoFocus
                  value={renameDraft}
                  maxLength={100}
                  onChange={(e) => setRenameDraft(e.target.value)}
                  placeholder="输入新的会话名称..."
                  style={{
                    width: '100%',
                    padding: '9px 12px',
                    borderRadius: 12,
                    border: '1px solid #DCDCE2',
                    fontSize: 13.5,
                    color: '#18181B',
                  }}
                />
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 8,
                  }}
                >
                  <button
                    type="button"
                    onClick={onCloseRename}
                    style={{
                      height: 32,
                      padding: '0 14px',
                      borderRadius: 999,
                      border: '1px solid #E5E5EA',
                      fontSize: 12.5,
                      color: '#52525B',
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="submit"
                    disabled={!renameDraft.trim()}
                    style={{
                      height: 32,
                      padding: '0 16px',
                      borderRadius: 999,
                      background: '#18181B',
                      color: '#FFFFFF',
                      fontSize: 12.5,
                      fontWeight: 500,
                      opacity: renameDraft.trim() ? 1 : 0.4,
                    }}
                  >
                    保存
                  </button>
                </div>
              </form>
            </ModalShell>
          )}

          {/* 7. Delete Assistant Dialog */}
          {deleteTarget && (
            <ModalShell
              icon={<Trash2 size={15} color="#DC2626" />}
              title="删除助理？"
              onClose={onCloseDelete}
              width={400}
            >
              <p
                style={{
                  fontSize: 13,
                  color: '#52525B',
                  lineHeight: 1.6,
                  marginBottom: 14,
                }}
              >
                「{deleteTarget.title}」将从助理列表移除，相关检查点记录也会一并清除。
              </p>
              <div
                style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}
              >
                <button
                  type="button"
                  onClick={onCloseDelete}
                  style={{
                    height: 32,
                    padding: '0 14px',
                    borderRadius: 999,
                    border: '1px solid #E5E5EA',
                    fontSize: 12.5,
                    color: '#52525B',
                  }}
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onConfirmDelete(deleteTarget.id);
                    onCloseDelete();
                  }}
                  style={{
                    height: 32,
                    padding: '0 16px',
                    borderRadius: 999,
                    background: '#DC2626',
                    color: '#FFFFFF',
                    fontSize: 12.5,
                    fontWeight: 500,
                  }}
                >
                  确认删除
                </button>
              </div>
            </ModalShell>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};

const ModalShell: React.FC<{
  icon?: React.ReactNode;
  title: string;
  subtitle?: string;
  width?: number;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ icon, title, subtitle, width = 460, onClose, children }) => (
  <motion.div
    initial={{ opacity: 0, scale: 0.96, y: 10 }}
    animate={{ opacity: 1, scale: 1, y: 0 }}
    exit={{ opacity: 0, scale: 0.96, y: 8 }}
    transition={GROK_SPRING_SNAPPY}
    onClick={(e) => e.stopPropagation()}
    style={{
      width: '100%',
      maxWidth: width,
      background: '#FFFFFF',
      borderRadius: 20,
      border: '1px solid #E6E6EB',
      boxShadow: '0 24px 60px rgba(0,0,0,0.14)',
      overflow: 'hidden',
    }}
  >
    <div
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'space-between',
        gap: 12,
        padding: '16px 18px 12px',
        borderBottom: '1px solid #F1F1F4',
      }}
    >
      <div>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            fontSize: 15,
            fontWeight: 600,
            color: '#18181B',
          }}
        >
          {icon}
          <span>{title}</span>
        </div>
        {subtitle && (
          <p style={{ fontSize: 12, color: '#7A7A84', marginTop: 3 }}>
            {subtitle}
          </p>
        )}
      </div>
      <motion.button
        type="button"
        whileHover={{ backgroundColor: '#F3F3F5' }}
        whileTap={{ scale: 0.92 }}
        onClick={onClose}
        style={{
          width: 28,
          height: 28,
          borderRadius: 999,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          color: '#71717A',
        }}
      >
        <X size={15} />
      </motion.button>
    </div>
    <div style={{ padding: '14px 18px 18px', maxHeight: '72vh', overflowY: 'auto' }}>
      {children}
    </div>
  </motion.div>
);

const SettingSwitchRow: React.FC<{
  title: string;
  desc: string;
  checked: boolean;
  onToggle: () => void;
}> = ({ title, desc, checked, onToggle }) => (
  <div
    style={{
      padding: '12px 14px',
      borderRadius: 14,
      border: '1px solid #EAEAEF',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    }}
  >
    <div>
      <div style={{ fontSize: 13.5, fontWeight: 600, color: '#18181B' }}>
        {title}
      </div>
      <div style={{ fontSize: 11.5, color: '#7A7A84', marginTop: 2 }}>
        {desc}
      </div>
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={onToggle}
      style={{
        width: 38,
        height: 21,
        borderRadius: 999,
        background: checked ? '#18181B' : '#E2E2E7',
        padding: 2,
        display: 'flex',
        alignItems: 'center',
        justifyContent: checked ? 'flex-end' : 'flex-start',
        transition: 'background-color 180ms ease',
        flexShrink: 0,
      }}
    >
      <motion.span
        layout
        transition={GROK_SPRING_SNAPPY}
        style={{
          width: 17,
          height: 17,
          borderRadius: 999,
          background: '#FFFFFF',
          boxShadow: '0 1px 2px rgba(0,0,0,0.16)',
        }}
      />
    </button>
  </div>
);
