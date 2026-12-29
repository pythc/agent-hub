import { X } from 'lucide-react';
import { useUiText } from '../../live/interfaceText';

export function CloseButton({ onClose }: { onClose: () => void }) {
  const t = useUiText();
  return (
    <button type="button" className="roppo-control roppo-close" aria-label={t('关闭')} onClick={onClose}>
      <X size={15} aria-hidden />
    </button>
  );
}
