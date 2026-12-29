import { motion, useReducedMotionConfig } from 'framer-motion';
import { PanelLeftClose, PanelLeftOpen, PanelRightClose, PanelRightOpen } from 'lucide-react';
import './sidebar-controls.css';

const controls = {
  left: {
    id: 'workspace-left-sidebar', close: '收起左侧栏', open: '展开左侧栏',
    CloseIcon: PanelLeftClose, OpenIcon: PanelLeftOpen,
  },
  right: {
    id: 'workspace-right-inspector', close: '收起右侧栏', open: '展开右侧工作台',
    CloseIcon: PanelRightClose, OpenIcon: PanelRightOpen,
  },
};

export function SidebarToggle({ side, open, onToggle }: {
  side: keyof typeof controls;
  open: boolean;
  onToggle: () => void;
}) {
  const reduced = useReducedMotionConfig();
  const control = controls[side];
  const Icon = open ? control.CloseIcon : control.OpenIcon;
  const label = open ? control.close : control.open;
  return (
    <motion.button
      type="button"
      className="sidebar-edge-toggle"
      data-side={side}
      title={label}
      aria-label={label}
      aria-expanded={open}
      aria-controls={control.id}
      whileTap={reduced ? undefined : { scale: 0.94 }}
      onClick={onToggle}
    >
      <Icon size={14.5} strokeWidth={1.9} aria-hidden="true" />
    </motion.button>
  );
}
