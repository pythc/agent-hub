import React, { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { X } from 'lucide-react';
import { agentDisplayName } from '../data/bots';
import { DirectProject } from '../data/harness';
import {
  BlobMascot,
  MASCOT_SKIN_OPTIONS,
  MascotVariant,
} from './BlobMascot';
import { ROPPO_SPRING_SNAPPY } from './ui/RoppoPrimitives';

interface NewAssistantModalProps {
  open: boolean;
  project: DirectProject | null;
  defaultVariant?: MascotVariant;
  onClose: () => void;
  onCreate: (options: { name: string; variant: MascotVariant }) => void;
}

export const NewAssistantModal: React.FC<NewAssistantModalProps> = ({
  open,
  project,
  defaultVariant = 'slack-manager',
  onClose,
  onCreate,
}) => {
  const [name, setName] = useState(agentDisplayName);
  const [variant, setVariant] = useState<MascotVariant>(defaultVariant);

  useEffect(() => {
    if (!open) return;
    setName(agentDisplayName);
    setVariant(defaultVariant);
  }, [open, project, defaultVariant]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const submit = () => {
    onCreate({ name: name.trim() || agentDisplayName, variant });
    onClose();
  };

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0, pointerEvents: 'none' }}
          transition={{ duration: 0.16 }}
          onClick={onClose}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 15, 18, 0.24)',
            backdropFilter: 'blur(6px)',
            WebkitBackdropFilter: 'blur(6px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 120,
            padding: 24,
          }}
        >
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.96, y: 8 }}
            transition={ROPPO_SPRING_SNAPPY}
            onClick={(e) => e.stopPropagation()}
            style={{
              width: '100%',
              maxWidth: 380,
              background: '#FFFFFF',
              borderRadius: 22,
              border: '1px solid rgba(0,0,0,0.08)',
              boxShadow: '0 24px 64px rgba(0,0,0,0.14)',
              padding: '16px 18px 18px',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
              }}
            >
              <div style={{ fontSize: 14, fontWeight: 600, color: '#161618' }}>
                新建助理
              </div>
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

            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                marginTop: 6,
              }}
            >
              <BlobMascot variant={variant} size={76} state="happy" />
              <input
                autoFocus
                value={name}
                maxLength={24}
                aria-label="会话名称"
                title="会话名称"
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submit();
                }}
                style={{
                  marginTop: 10,
                  width: '100%',
                  maxWidth: 240,
                  textAlign: 'center',
                  fontSize: 15,
                  fontWeight: 600,
                  color: '#141416',
                  padding: '6px 12px',
                  borderRadius: 11,
                  border: '1px solid #E6E6EC',
                  background: '#FAFAFC',
                  outline: 'none',
                }}
              />
              {project && (
                <div
                  style={{
                    marginTop: 6,
                    fontSize: 11.4,
                    color: '#8E8E96',
                    whiteSpace: 'nowrap',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    maxWidth: '100%',
                  }}
                >
                  {project.cwd} · {project.branch}
                </div>
              )}
            </div>

            <div
              style={{
                marginTop: 16,
                fontSize: 11.4,
                color: '#8E8E93',
                marginBottom: 8,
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
                gap: 8,
              }}
            >
              {MASCOT_SKIN_OPTIONS.map((skin) => {
                const selected = variant === skin.variant;
                return (
                  <motion.button
                    key={skin.variant}
                    type="button"
                    title={skin.label}
                    whileHover={{ scale: 1.06 }}
                    whileTap={{ scale: 0.94 }}
                    onClick={() => setVariant(skin.variant)}
                    style={{
                      width: 52,
                      height: 52,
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
                      size={34}
                      state="idle"
                      interactive={false}
                      animated={false}
                    />
                  </motion.button>
                );
              })}
            </div>

            <div
              style={{
                marginTop: 18,
                display: 'flex',
                justifyContent: 'flex-end',
                gap: 8,
              }}
            >
              <motion.button
                type="button"
                whileTap={{ scale: 0.97 }}
                onClick={onClose}
                style={{
                  height: 32,
                  padding: '0 14px',
                  borderRadius: 999,
                  background: '#F4F4F6',
                  fontSize: 12.6,
                  fontWeight: 500,
                  color: '#3A3A40',
                }}
              >
                取消
              </motion.button>
              <motion.button
                type="button"
                whileHover={{ scale: 1.02 }}
                whileTap={{ scale: 0.97 }}
                onClick={submit}
                style={{
                  height: 32,
                  padding: '0 16px',
                  borderRadius: 999,
                  background: '#18181B',
                  fontSize: 12.6,
                  fontWeight: 600,
                  color: '#FFFFFF',
                }}
              >
                创建
              </motion.button>
            </div>
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
