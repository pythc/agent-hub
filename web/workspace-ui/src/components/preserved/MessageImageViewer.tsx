import { useId, useLayoutEffect, useRef } from 'react';
import { Download, X } from 'lucide-react';
import type { ChatMessageAttachment } from '../../data/bots';
import './message-image-viewer.css';

export function MessageImageViewer({ file, onClose }: {
  file: ChatMessageAttachment;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const title = useId();
  const source = file.previewUrl ?? file.url;

  useLayoutEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    closeButton.current?.focus({ preventScroll: true });
    return () => modal.close();
  }, []);

  return (
    <dialog
      ref={dialog}
      className="message-image-viewer"
      aria-labelledby={title}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <header className="message-image-viewer__header">
        <h2 id={title} className="message-image-viewer__filename" title={file.name}>{file.name}</h2>
        <div className="message-image-viewer__actions">
          <a className="message-image-viewer__action" href={file.url ?? source} download={file.name} aria-label="下载图片">
            <Download size={18} aria-hidden="true" />
          </a>
          <button ref={closeButton} className="message-image-viewer__action" type="button" aria-label="关闭图片" onClick={onClose}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
      </header>
      <img className="message-image-viewer__image" src={source} alt={file.name} />
    </dialog>
  );
}
