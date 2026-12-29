import React, { useRef } from 'react';
import { useInterfacePreferences } from '../../live/interfacePreferences';

const zh = (label: string, _english: string) => label;
const en = (_label: string, english: string) => english;
export const useLabels = () => (useInterfacePreferences().language === 'en' ? en : zh);

export function Action({
  label,
  children,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { label: string }) {
  return (
    <button type="button" className="wb-icon" title={label} aria-label={label} {...props}>
      {children}
    </button>
  );
}

export function ResizeHandle({
  label,
  vertical,
  value,
  change,
}: {
  label: string;
  vertical?: boolean;
  value: number;
  change: (value: number) => void;
}) {
  const drag = useRef<number>();
  const position = (event: React.PointerEvent) => (vertical ? -event.clientY : event.clientX);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation={vertical ? 'horizontal' : 'vertical'}
      className={vertical ? 'wb-grip row' : 'wb-grip'}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        const box = event.currentTarget.parentElement?.getBoundingClientRect();
        drag.current = (box ? (vertical ? box.height : box.width) : value) - position(event);
      }}
      onPointerMove={(event) => {
        if (drag.current !== undefined) change(drag.current + position(event));
      }}
      onLostPointerCapture={() => {
        drag.current = undefined;
      }}
      onKeyDown={(event) => {
        const delta =
          event.key === (vertical ? 'ArrowUp' : 'ArrowRight')
            ? 16
            : event.key === (vertical ? 'ArrowDown' : 'ArrowLeft')
              ? -16
              : 0;
        if (delta) {
          event.preventDefault();
          change(value + delta);
        }
      }}
    />
  );
}

export function quote(title: string, text: string) {
  const fence = String.fromCharCode(96).repeat(
    Math.max(3, ...Array.from(text.matchAll(/\x60+/g), (m) => m[0].length + 1)),
  );
  return title + '\n' + fence + '\n' + text + '\n' + fence;
}
export async function copy(text: string, done: (message: string) => void, t: typeof zh) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    done(t('复制失败', 'Copy failed'));
    return;
  }
  done(t('已复制', 'Copied'));
}
