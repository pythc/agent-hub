import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Clock, FileText, X } from 'lucide-react';
import { BotProfile } from '../data/bots';
import { GrokBotState } from '../engine/grok-player.js';
import {
  BlobMascot,
  MASCOT_SKIN_OPTIONS,
  MascotVariant,
} from './BlobMascot';
import { GROK_SPRING_SNAPPY } from './ui/GrokPrimitives';

interface CompanionPopoverProps {
  open: boolean;
  onClose: () => void;
  bot: BotProfile;
  botState: GrokBotState;
  onToggleRoutine: (botId: string, routineId: string) => void;
  onChangeVariant: (botId: string, variant: MascotVariant) => void;
  onRenameBot: (botId: string, name: string) => void;
  onOpenComputer: () => void;
}

export const CompanionPopover: React.FC<CompanionPopoverProps> = ({
  open,
  onClose,
  bot,
  botState,
  onToggleRoutine,
  onChangeVariant,
  onRenameBot,
  onOpenComputer,
}) => {
  const [subTab, setSubTab] = useState<'activity' | 'knowledge'>('activity');
  const cardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setSubTab('activity');
    const onPointerDown = (e: PointerEvent) => {
      if (
        e.target instanceof Node &&
        cardRef.current &&
        !cardRef.current.contains(e.target) &&
        !(e.target instanceof Element && e.target.closest('[data-top-roppo-trigger]'))
      ) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={cardRef}
          key="top-companion-popover"
          initial={{ opacity: 0, y: -10, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -8, scale: 0.97 }}
          transition={GROK_SPRING_SNAPPY}
          style={{
            position: 'absolute',
            top: 116,
            left: 'calc(50% - 154px)',
            width: 308,
            maxHeight: 'calc(100vh - 96px)',
            overflowY: 'auto',
            background: 'rgba(255, 255, 255, 0.97)',
            backdropFilter: 'blur(22px)',
            WebkitBackdropFilter: 'blur(22px)',
            border: '1px solid #E6E6EC',
            borderRadius: 22,
            boxShadow:
              '0 22px 54px rgba(0, 0, 0, 0.12), 0 2px 8px rgba(0, 0, 0, 0.04)',
            padding: '12px 16px 18px',
            zIndex: 75,
          }}
          className="clean-scroll"
        >
          {/* Close button */}
          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <motion.button
              type="button"
              whileHover={{ backgroundColor: '#F3F3F5', color: '#18181B' }}
              whileTap={{ scale: 0.92 }}
              onClick={onClose}
              style={{
                width: 26,
                height: 26,
                borderRadius: 999,
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                color: '#71717A',
              }}
            >
              <X size={15} />
            </motion.button>
          </div>

          {/* Living 3D Roppo Hero */}
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              paddingBottom: 16,
            }}
          >
            <BlobMascot
              variant={bot.variant}
              size={74}
              state={botState}
              enableClickPoke
            />
            <input
              value={bot.name}
              maxLength={24}
              aria-label="助理名称"
              onChange={(e) => onRenameBot(bot.id, e.target.value)}
              style={{
                marginTop: 11,
                width: '100%',
                maxWidth: 220,
                textAlign: 'center',
                fontSize: 16,
                fontWeight: 600,
                color: '#141416',
                padding: '4px 10px',
                borderRadius: 10,
                border: '1px solid transparent',
                background: 'transparent',
                outline: 'none',
              }}
              onFocus={(e) => {
                e.currentTarget.style.border = '1px solid #E2E2E8';
                e.currentTarget.style.background = '#FFFFFF';
              }}
              onBlur={(e) => {
                e.currentTarget.style.border = '1px solid transparent';
                e.currentTarget.style.background = 'transparent';
              }}
            />

            <div
              style={{
                marginTop: 10,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
              }}
            >
              {(
                [
                  { key: 'activity', label: '动态' },
                  { key: 'knowledge', label: '资料库' },
                ] as const
              ).map((t) => {
                const active = subTab === t.key;
                return (
                  <button
                    key={t.key}
                    type="button"
                    onClick={() => setSubTab(t.key)}
                    style={{
                      position: 'relative',
                      padding: '4.5px 12px',
                      borderRadius: 999,
                      fontSize: 12.2,
                      fontWeight: active ? 600 : 500,
                      color: active ? '#161618' : '#85858D',
                    }}
                  >
                    {active && (
                      <motion.span
                        layoutId="top-companion-tab-pill"
                        transition={{
                          type: 'spring',
                          stiffness: 480,
                          damping: 34,
                        }}
                        style={{
                          position: 'absolute',
                          inset: 0,
                          borderRadius: 999,
                          background: '#EFEFF1',
                          zIndex: 0,
                        }}
                      />
                    )}
                    <span style={{ position: 'relative', zIndex: 1 }}>
                      {t.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {subTab === 'activity' ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              {/* 例行任务 */}
              <section>
                <div
                  style={{
                    fontSize: 11.4,
                    color: '#8E8E93',
                    marginBottom: 7,
                    paddingLeft: 2,
                  }}
                >
                  例行任务
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 7 }}>
                  {bot.routines.map((routine) => (
                    <div
                      key={routine.id}
                      style={{
                        border: '1px solid #EFEFF2',
                        borderRadius: 14,
                        padding: '10px 12px',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        background: '#FFFFFF',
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
                        <Clock
                          size={14.5}
                          color="#A0A0A8"
                          style={{ flexShrink: 0 }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div
                            style={{
                              fontSize: 12.4,
                              fontWeight: 500,
                              color: '#1C1C20',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}
                          >
                            {routine.title}
                          </div>
                          <div
                            style={{
                              fontSize: 11.2,
                              marginTop: 2,
                              color: routine.enabled ? '#16A34A' : '#9A9AA2',
                            }}
                          >
                            {routine.enabled
                              ? routine.scheduleHint || '运行中'
                              : '已暂停'}
                          </div>
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => onToggleRoutine(bot.id, routine.id)}
                        style={{
                          width: 34,
                          height: 20,
                          borderRadius: 999,
                          padding: 2,
                          background: routine.enabled ? '#18181B' : '#E6E6EB',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: routine.enabled
                            ? 'flex-end'
                            : 'flex-start',
                          flexShrink: 0,
                        }}
                      >
                        <motion.span
                          layout
                          transition={{
                            type: 'spring',
                            stiffness: 560,
                            damping: 32,
                          }}
                          style={{
                            width: 16,
                            height: 16,
                            borderRadius: 999,
                            background: '#FFFFFF',
                            boxShadow: '0 1px 3px rgba(0,0,0,0.16)',
                          }}
                        />
                      </button>
                    </div>
                  ))}
                </div>
              </section>

              {/* 电脑 */}
              <section>
                <div
                  style={{
                    fontSize: 11.4,
                    color: '#8E8E93',
                    marginBottom: 7,
                    paddingLeft: 2,
                  }}
                >
                  电脑
                </div>
                <motion.button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenComputer();
                  }}
                  whileHover={{ y: -1, borderColor: '#DFDFE6' }}
                  whileTap={{ scale: 0.985 }}
                  style={{
                    width: '100%',
                    border: '1px solid #EFEFF2',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    background: '#FFFFFF',
                    textAlign: 'left',
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: '#1C1C20',
                      }}
                    >
                      Roppo 的电脑
                    </div>
                    <div
                      style={{
                        fontSize: 11.4,
                        marginTop: 2,
                        color:
                          bot.computerStatus === 'running'
                            ? '#22C55E'
                            : '#9A9AA2',
                      }}
                    >
                      {bot.computerStatus === 'running' ? '运行中' : '休眠中'}
                    </div>
                  </div>
                  <div
                    style={{
                      width: 54,
                      height: 34,
                      borderRadius: 7,
                      background:
                        'linear-gradient(135deg, #d7d8dc 0%, #b5b7bd 52%, #e3e4e8 100%)',
                      border: '1px solid rgba(0,0,0,0.06)',
                    }}
                  />
                </motion.button>
              </section>

              {/* 外观 · 皮肤 */}
              <section>
                <div
                  style={{
                    fontSize: 11.4,
                    color: '#8E8E93',
                    marginBottom: 7,
                    paddingLeft: 2,
                  }}
                >
                  皮肤
                </div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 6,
                    border: '1px solid #EFEFF2',
                    borderRadius: 14,
                    padding: '9px 10px',
                    background: '#FFFFFF',
                  }}
                >
                  {MASCOT_SKIN_OPTIONS.map((skin) => {
                    const selected = bot.variant === skin.variant;
                    return (
                      <motion.button
                        key={skin.variant}
                        type="button"
                        title={skin.label}
                        whileHover={{ scale: 1.06 }}
                        whileTap={{ scale: 0.94 }}
                        onClick={() => onChangeVariant(bot.id, skin.variant)}
                        style={{
                          width: 40,
                          height: 40,
                          borderRadius: 999,
                          background: '#F4F4F6',
                          border: selected
                            ? '2px solid #18181B'
                            : '2px solid transparent',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          overflow: 'hidden',
                        }}
                      >
                        <BlobMascot
                          variant={skin.variant}
                          size={26}
                          state="idle"
                          interactive={false}
                          animated={false}
                        />
                      </motion.button>
                    );
                  })}
                </div>
              </section>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {bot.knowledge.map((item) => (
                <div
                  key={item.id}
                  style={{
                    border: '1px solid #EFEFF2',
                    borderRadius: 14,
                    padding: '10px 12px',
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 9,
                  }}
                >
                  <FileText
                    size={14}
                    color="#8E8E96"
                    style={{ marginTop: 2, flexShrink: 0 }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        fontSize: 12.4,
                        fontWeight: 500,
                        color: '#1C1C20',
                      }}
                    >
                      {item.title}
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontSize: 11.2,
                        color: '#8E8E96',
                      }}
                    >
                      <span>{item.meta}</span>
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 6,
                          background: '#F4F4F6',
                          color: '#55555D',
                        }}
                      >
                        {item.tag}
                      </span>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  );
};
