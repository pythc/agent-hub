import React, { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { RotateCcw } from 'lucide-react';
import { ChoiceOption, InlineChoiceCardData } from '../data/bots';

interface InlineChoiceCardProps {
  card: InlineChoiceCardData;
  onSelectOption: (cardId: string, option: ChoiceOption) => void;
  onResetOption: (cardId: string) => void;
  isLatestUnanswered?: boolean;
}

// A window listener still sees keys from outside an inert or covered chat.
// A shortcut is available only when the corresponding button can be clicked.
function choiceAvailable(button: HTMLButtonElement | null, target: EventTarget | null) {
  if (!button || button.matches(':disabled') || document.visibilityState !== 'visible' ||
    button.closest('[inert], [hidden], [aria-hidden="true"], [aria-disabled="true"]') ||
    document.querySelector('.workspace-scrim, dialog[open], [aria-modal="true"]')) return false;
  if (target instanceof Element && target !== document.body && target !== document.documentElement) {
    if (!button.closest('.conversation-stage')?.contains(target) || target.closest('input, textarea, select, [role=textbox]') ||
      (target instanceof HTMLElement && target.isContentEditable)) return false;
  }
  if (button.checkVisibility && !button.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
  const rect = button.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 &&
    button.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2));
}

export const InlineChoiceCard: React.FC<InlineChoiceCardProps> = ({
  card,
  onSelectOption,
  onResetOption,
  isLatestUnanswered = false,
}) => {
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [cardHovered, setCardHovered] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const composing = useRef(false);

  // Support pressing A / B / C directly on keyboard when input isn't focused
  useEffect(() => {
    if (card.selectedKey !== null || !isLatestUnanswered) {
      composing.current = false;
      return;
    }
    const start = () => { composing.current = true; };
    const end = () => { composing.current = false; };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || composing.current || e.isComposing || e.keyCode === 229) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const key = e.key.toUpperCase();
      const index = card.options.findIndex(o => o.key === key);
      if (index >= 0 && choiceAvailable(root.current?.querySelector<HTMLButtonElement>(`[data-choice-option="${index}"]`) ?? null, e.target)) {
        e.preventDefault();
        onSelectOption(card.id, card.options[index]);
      }
    };
    window.addEventListener('compositionstart', start);
    window.addEventListener('compositionend', end);
    window.addEventListener('blur', end);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('compositionstart', start);
      window.removeEventListener('compositionend', end);
      window.removeEventListener('blur', end);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [card, isLatestUnanswered, onSelectOption]);

  const visibleOptions =
    card.selectedKey !== null
      ? card.options.filter((opt) => opt.key === card.selectedKey)
      : card.options;

  return (
    <motion.div
      ref={root}
      layout
      onMouseEnter={() => setCardHovered(true)}
      onMouseLeave={() => setCardHovered(false)}
      transition={{
        layout: { type: 'spring', stiffness: 420, damping: 34, mass: 0.8 },
      }}
      style={{
        width: '100%',
        maxWidth: 504,
        background: 'var(--workspace-control, #FFFFFF)',
        border: '1px solid var(--workspace-border, #EAEAEF)',
        borderRadius: 18,
        padding: '11px 15px',
        boxShadow: 'var(--shadow-card)',
        position: 'relative',
        overflow: 'hidden',
      }}
    >
      {/* Question Header */}
      <motion.div
        layout="position"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          marginBottom: 10,
        }}
      >
        <span
          style={{
            fontSize: 13,
            color: 'var(--workspace-subtle, #8E8E93)',
            fontWeight: 400,
            lineHeight: 1.4,
          }}
        >
          {card.question}
        </span>

        {card.selectedKey !== null && (
          <motion.button
            initial={false}
            animate={{ opacity: cardHovered ? 1 : 0 }}
            transition={{ duration: 0.16 }}
            onClick={() => onResetOption(card.id)}
            title="重新展开选项体验折叠动效"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 4,
              fontSize: 11.5,
              color: 'var(--workspace-subtle, #8E8E93)',
              padding: '2px 7px',
              borderRadius: 999,
              background: 'var(--workspace-control-hover, #F4F4F6)',
              flexShrink: 0,
            }}
          >
            <RotateCcw size={10.5} />
            <span>重选</span>
          </motion.button>
        )}
      </motion.div>

      {/* Options List — smoothly collapses unused choices when answered */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <AnimatePresence initial={false} mode="popLayout">
          {visibleOptions.map((opt, index) => {
            const isSelected = card.selectedKey === opt.key;
            const isHovered = hoveredKey === opt.key && !isSelected;

            return (
              <motion.button
                layout
                key={opt.key}
                data-choice-option={index}
                initial={{ opacity: 0, y: 6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96, y: -4 }}
                transition={{
                  type: 'spring',
                  stiffness: 450,
                  damping: 33,
                  mass: 0.75,
                }}
                disabled={isSelected}
                onMouseEnter={() => setHoveredKey(opt.key)}
                onMouseLeave={() => setHoveredKey(null)}
                onClick={() => {
                  if (!isSelected) {
                    onSelectOption(card.id, opt);
                  }
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  width: '100%',
                  textAlign: 'left',
                  padding: isSelected ? '2px 0' : '7px 9px',
                  margin: isSelected ? '0' : '0 -9px',
                  borderRadius: 11,
                  background: isHovered ? 'var(--workspace-control-hover, #F5F7FA)' : 'transparent',
                  cursor: isSelected ? 'default' : 'pointer',
                  transition: 'background-color 0.14s ease',
                }}
              >
                {/* Keycap Badge (A / B / C) */}
                <motion.span
                  layout
                  animate={{
                    backgroundColor:
                      isSelected || isHovered ? '#248BF5' : 'var(--workspace-border, #EFEFF2)',
                    color: isSelected || isHovered ? '#FFFFFF' : 'var(--workspace-subtle, #55555C)',
                    scale: isHovered ? 1.05 : 1,
                  }}
                  transition={{ duration: 0.15 }}
                  style={{
                    width: 20,
                    height: 20,
                    borderRadius: 6,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: 11.5,
                    fontWeight: 600,
                    flexShrink: 0,
                  }}
                >
                  {opt.key}
                </motion.span>

                <span
                  style={{
                    fontSize: 13,
                    fontWeight: isSelected ? 500 : 450,
                    color: 'var(--workspace-control-ink, #18181B)',
                    lineHeight: 1.45,
                  }}
                >
                  {opt.label}
                </span>
              </motion.button>
            );
          })}
        </AnimatePresence>
      </div>
    </motion.div>
  );
};
