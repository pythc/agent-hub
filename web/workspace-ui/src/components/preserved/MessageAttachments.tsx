import { useState } from 'react';
import { FileClock, FileText } from 'lucide-react';
import { useOpenEvidence } from '../../live/evidence-navigation';
import { useUiText } from '../../live/interfaceText';
import type { ChatMessageAttachment } from '../../data/bots';
import './message-attachments.css';

type OpenImage = (file: ChatMessageAttachment) => void;

function MessageAttachment({ file, openImage }: {
  file: ChatMessageAttachment;
  openImage: OpenImage;
}) {
  const [failedPreview, setFailedPreview] = useState<string>();
  const preview = file.thumbnailUrl ?? file.previewUrl;
  if (file.isImage && preview && failedPreview !== preview) {
    return (
      <button type="button" className="chat-attachment-image" onClick={() => openImage(file)}
        aria-label={`打开图片 ${file.name}`} title={file.name}>
        <img src={preview} alt={file.name} loading="lazy" decoding="async" onError={() => setFailedPreview(preview)} />
      </button>
    );
  }

  const url = preview && preview !== failedPreview ? preview : file.url ?? preview;
  const label = (
    <>
      <FileText size={12} aria-hidden="true" />
      <span className="chat-attachment-name">{file.name}</span>
      <span className="chat-attachment-size">{file.sizeLabel}</span>
    </>
  );
  return url ? (
    <a className="chat-attachment-file" href={url} title={file.name}
      {...(file.isImage ? { download: file.name } : { target: '_blank', rel: 'noopener noreferrer' })}>{label}</a>
  ) : (
    <span className="chat-attachment-file" title={file.name}>{label}</span>
  );
}

export function MessageAttachments({ files, openImage }: {
  files?: readonly ChatMessageAttachment[];
  openImage: OpenImage;
}) {
  const t = useUiText();
  const open = useOpenEvidence();
  if (!files?.length) return null;
  return (
    <div className="chat-attachments" data-multiple={files.length > 1}>
      {files.map((file, index) => {
        const delivery = file.delivery;
        if (!delivery) return <MessageAttachment key={file.id ?? index} file={file} openImage={openImage} />;
        const label = t('查看来源 {name}').replace('{name}', () => file.name);
        return <div className="chat-delivery" key={delivery.deliveryId}>
          <MessageAttachment file={file} openImage={openImage} />
          <button type="button" className="chat-delivery-origin" aria-label={label} title={label}
            onClick={() => open(delivery)}><FileClock size={13} aria-hidden />{t('来源')}</button>
        </div>;
      })}
    </div>
  );
}
