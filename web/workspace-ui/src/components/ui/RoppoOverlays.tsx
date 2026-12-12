import React, { useEffect, useMemo, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import {
  AlertCircle,
  Check,
  CornerDownLeft,
  Search,
  X,
} from 'lucide-react';
import { BlobMascot, MascotVariant } from '../BlobMascot';
import { ROPPO_SPRING_GLIDE, ROPPO_SPRING_SNAPPY, RoppoButton } from './RoppoPrimitives';

/* ============================================================================
 * 1. Stacked Spring Toast System (Collapsed Deck -> Fan-Out on Hover)
 * ========================================================================== */
export interface RoppoToastItem {
  id: string;
  title: string;
  description?: string;
  tone?: 'default' | 'success' | 'danger' | 'bot';
  botVariant?: MascotVariant;
  actionLabel?: string;
  onAction?: () => void;
}

export const RoppoToastViewport: React.FC<{
  toasts: RoppoToastItem[];
  onDismiss: (id: string) => void;
}> = ({ toasts, onDismiss }) => {
  const [expanded, setExpanded] = useState(false);

  // Newest toast is last in array; display up to 4 most recent
  const visible = toasts.slice(-4).reverse();

  return (
    <div
      onMouseEnter={() => setExpanded(true)}
      onMouseLeave={() => setExpanded(false)}
      style={{
        position: 'fixed',
        right: 22,
        bottom: 22,
        width: 332,
        zIndex: 150,
        pointerEvents: visible.length === 0 ? 'none' : 'auto',
      }}
    >
      <div
        style={{
          position: 'relative',
          height: expanded ? visible.length * 76 : visible.length > 0 ? 78 : 0,
          transition: 'height 0.25s cubic-bezier(0.22, 1, 0.36, 1)',
        }}
      >
        <AnimatePresence initial={false}>
          {visible.map((t, depth) => {
            const yOffset = expanded ? -depth * 74 : -depth * 10;
            const scale = expanded ? 1 : 1 - depth * 0.045;
            const opacity = depth > 2 && !expanded ? 0 : 1 - (expanded ? 0 : depth * 0.16);

            return (
              <motion.div
                key={t.id}
                layout
                initial={{ opacity: 0, y: 24, scale: 0.92 }}
                animate={{
                  opacity,
                  y: yOffset,
                  scale,
                  zIndex: 40 - depth,
                }}
                exit={{ opacity: 0, y: 14, scale: 0.92 }}
                transition={ROPPO_SPRING_GLIDE}
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  bottom: 0,
                  background: t.tone === 'default' ? '#18181B' : '#FFFFFF',
                  color: t.tone === 'default' ? '#FFFFFF' : '#18181B',
                  border:
                    t.tone === 'default'
                      ? '1px solid rgba(255,255,255,0.08)'
                      : '1px solid rgba(0,0,0,0.085)',
                  borderRadius: 16,
                  padding: '11px 13px',
                  boxShadow:
                    '0 12px 34px rgba(0, 0, 0, 0.12), 0 2px 6px rgba(0, 0, 0, 0.04)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  transformOrigin: 'bottom center',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    minWidth: 0,
                  }}
                >
                  {t.tone === 'bot' && (
                    <BlobMascot
                      variant={t.botVariant ?? 'alex'}
                      size={24}
                      state="happy"
                      interactive={false}
                    />
                  )}
                  {t.tone === 'success' && (
                    <span
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 999,
                        background: '#ECFDF3',
                        color: '#16A34A',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <Check size={13} strokeWidth={2.5} />
                    </span>
                  )}
                  {t.tone === 'danger' && (
                    <span
                      style={{
                        width: 22,
                        height: 22,
                        borderRadius: 999,
                        background: '#FFF1F2',
                        color: '#E11D48',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                      }}
                    >
                      <AlertCircle size={13.5} />
                    </span>
                  )}

                  <div style={{ minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.8,
                        fontWeight: 600,
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                      }}
                    >
                      {t.title}
                    </div>
                    {t.description && (
                      <div
                        style={{
                          fontSize: 11.8,
                          marginTop: 1.5,
                          color:
                            t.tone === 'default'
                              ? 'rgba(255,255,255,0.68)'
                              : '#6E6E77',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {t.description}
                      </div>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    flexShrink: 0,
                  }}
                >
                  {t.actionLabel && (
                    <motion.button
                      whileTap={{ scale: 0.92 }}
                      onClick={() => {
                        t.onAction?.();
                        onDismiss(t.id);
                      }}
                      style={{
                        padding: '4px 9px',
                        borderRadius: 999,
                        fontSize: 11.5,
                        fontWeight: 600,
                        background:
                          t.tone === 'default'
                            ? 'rgba(255,255,255,0.16)'
                            : '#F3F3F5',
                        color: 'inherit',
                      }}
                    >
                      {t.actionLabel}
                    </motion.button>
                  )}

                  <motion.button
                    whileTap={{ scale: 0.86 }}
                    onClick={() => onDismiss(t.id)}
                    style={{
                      color:
                        t.tone === 'default'
                          ? 'rgba(255,255,255,0.6)'
                          : '#8E8E96',
                      display: 'inline-flex',
                      padding: 2,
                    }}
                  >
                    <X size={13.5} />
                  </motion.button>
                </div>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
};

/* ============================================================================
 * 2. RoppoCommandPalette — Spotlight `⌘K` Modal with Sliding Selection Pill
 * ========================================================================== */
export interface CommandEntry {
  id: string;
  group: string;
  label: string;
  shortcut?: string;
  botVariant?: MascotVariant;
  onSelect: () => void;
}

export const RoppoCommandPalette: React.FC<{
  open: boolean;
  onClose: () => void;
  commands: CommandEntry[];
}> = ({ open, onClose, commands }) => {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) || c.group.toLowerCase().includes(q)
    );
  }, [commands, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIndex((i) =>
          filtered.length ? (i - 1 + filtered.length) % filtered.length : 0
        );
      } else if (e.key === 'Enter' && filtered[activeIndex]) {
        e.preventDefault();
        filtered[activeIndex].onSelect();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, filtered, activeIndex, onClose]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 18, 0.22)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'flex-start',
            justifyContent: 'center',
            paddingTop: '13vh',
            zIndex: 140,
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.95, y: -10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: -8 }}
            transition={ROPPO_SPRING_SNAPPY}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 480,
              background: '#FFFFFF',
              borderRadius: 20,
              border: '1px solid rgba(0, 0, 0, 0.085)',
              boxShadow: '0 24px 64px rgba(0, 0, 0, 0.14)',
              overflow: 'hidden',
            }}
          >
            {/* Search Input Header */}
            <div
              style={{
                padding: '12px 15px',
                borderBottom: '1px solid #EFEFF2',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <Search size={15.5} color="#8E8E96" />
              <input
                autoFocus
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜索动作、切换分身或跳转组件..."
                style={{
                  flex: 1,
                  fontSize: 13.8,
                  color: '#18181B',
                }}
              />
              <kbd
                style={{
                  padding: '2px 6px',
                  borderRadius: 6,
                  background: '#F3F3F5',
                  color: '#787880',
                  fontSize: 10.5,
                  fontFamily: 'SF Mono, ui-monospace, monospace',
                }}
              >
                ESC
              </kbd>
            </div>

            {/* Command List */}
            <div
              className="clean-scroll"
              style={{
                maxHeight: 310,
                overflowY: 'auto',
                padding: 6,
              }}
            >
              {filtered.length === 0 ? (
                <div
                  style={{
                    padding: '28px 14px',
                    textAlign: 'center',
                    fontSize: 12.8,
                    color: '#8E8E96',
                  }}
                >
                  未找到匹配的指令
                </div>
              ) : (
                filtered.map((cmd, idx) => {
                  const active = idx === activeIndex;
                  return (
                    <button
                      type="button"
                      key={cmd.id}
                      onMouseEnter={() => setActiveIndex(idx)}
                      onClick={() => {
                        cmd.onSelect();
                        onClose();
                      }}
                      style={{
                        position: 'relative',
                        width: '100%',
                        padding: '9px 11px',
                        borderRadius: 11,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 10,
                        textAlign: 'left',
                      }}
                    >
                      {active && (
                        <motion.span
                          layoutId="cmd-palette-highlight"
                          transition={{
                            type: 'spring',
                            stiffness: 520,
                            damping: 36,
                          }}
                          style={{
                            position: 'absolute',
                            inset: 0,
                            borderRadius: 11,
                            background: '#F3F3F6',
                            zIndex: 0,
                          }}
                        />
                      )}

                      <div
                        style={{
                          position: 'relative',
                          zIndex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 9,
                        }}
                      >
                        {cmd.botVariant && (
                          <BlobMascot
                            variant={cmd.botVariant}
                            size={19}
                            interactive={false}
                          />
                        )}
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: active ? 550 : 450,
                            color: '#18181B',
                          }}
                        >
                          {cmd.label}
                        </span>
                        <span
                          style={{
                            fontSize: 11.2,
                            color: '#9A9AA2',
                          }}
                        >
                          {cmd.group}
                        </span>
                      </div>

                      <div
                        style={{
                          position: 'relative',
                          zIndex: 1,
                          display: 'flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        {cmd.shortcut ? (
                          <kbd
                            style={{
                              padding: '2px 6px',
                              borderRadius: 6,
                              background: active ? '#FFFFFF' : '#F3F3F5',
                              color: '#6E6E77',
                              fontSize: 10.8,
                              fontFamily: 'SF Mono, ui-monospace, monospace',
                            }}
                          >
                            {cmd.shortcut}
                          </kbd>
                        ) : (
                          active && <CornerDownLeft size={12.5} color="#8E8E96" />
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/* ============================================================================
 * 3. RoppoModal — Minimalist Squircle Dialog with Tactile Footer
 * ========================================================================== */
export const RoppoModal: React.FC<{
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children?: React.ReactNode;
  confirmLabel?: string;
  onConfirm?: () => void;
}> = ({
  open,
  onClose,
  title,
  description,
  children,
  confirmLabel = '确认执行',
  onConfirm,
}) => {
  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 18, 0.22)',
            backdropFilter: 'blur(5px)',
            WebkitBackdropFilter: 'blur(5px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: 20,
            zIndex: 135,
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.93, y: 10 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            transition={ROPPO_SPRING_SNAPPY}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 400,
              background: '#FFFFFF',
              borderRadius: 22,
              border: '1px solid rgba(0,0,0,0.08)',
              boxShadow: '0 24px 60px rgba(0,0,0,0.14)',
              padding: '20px 22px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginBottom: 8,
              }}
            >
              <h3 style={{ fontSize: 15.5, fontWeight: 600, color: '#141416' }}>
                {title}
              </h3>
              <motion.button
                whileHover={{ backgroundColor: '#F3F3F5' }}
                whileTap={{ scale: 0.9 }}
                onClick={onClose}
                style={{
                  width: 26,
                  height: 26,
                  borderRadius: 999,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: '#787880',
                }}
              >
                <X size={15} />
              </motion.button>
            </div>

            {description && (
              <p
                style={{
                  fontSize: 13,
                  lineHeight: 1.56,
                  color: '#63636B',
                  marginBottom: 14,
                }}
              >
                {description}
              </p>
            )}

            {children && <div style={{ marginBottom: 16 }}>{children}</div>}

            <div
              style={{
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
              }}
            >
              <RoppoButton variant="secondary" onClick={onClose}>
                取消
              </RoppoButton>
              <RoppoButton
                variant="primary"
                onClick={() => {
                  onConfirm?.();
                  onClose();
                }}
              >
                {confirmLabel}
              </RoppoButton>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};

/* ============================================================================
 * 4. RoppoHoverCard — Cross-Pane Speech Bubble Popover (Alex Style)
 * ========================================================================== */
export const RoppoHoverCard: React.FC<{
  trigger: React.ReactNode;
  botName: string;
  botVariant: MascotVariant;
  statusText: string;
}> = ({ trigger, botName, botVariant, statusText }) => {
  const [hovered, setHovered] = useState(false);

  return (
    <div
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      style={{ position: 'relative', display: 'inline-flex' }}
    >
      {trigger}
      <AnimatePresence>
        {hovered && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.97 }}
            transition={ROPPO_SPRING_SNAPPY}
            style={{
              position: 'absolute',
              left: 0,
              bottom: 'calc(100% + 10px)',
              width: 264,
              background: '#FFFFFF',
              border: '1px solid rgba(0, 0, 0, 0.085)',
              borderRadius: 16,
              padding: '11px 14px 12px',
              boxShadow: 'var(--shadow-popover)',
              zIndex: 70,
              pointerEvents: 'none',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 6,
                marginBottom: 4,
              }}
            >
              <BlobMascot
                variant={botVariant}
                size={16}
                interactive={false}
                glanceDirection="up-right"
              />
              <span
                style={{ fontSize: 13.2, fontWeight: 600, color: '#141416' }}
              >
                {botName}
              </span>
            </div>
            <p
              style={{
                fontSize: 12.6,
                lineHeight: 1.48,
                color: '#55555E',
              }}
            >
              {statusText}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
