import { useEffect, useState } from 'react';
import type { DeliveryEvidence } from '../../../shared/delivery-evidence';
import { useUiText } from '../live/interfaceText';
import { useReviewActive } from '../live/review-navigation';

type Version = DeliveryEvidence['version'];

export function supportsPreview(file: Version) {
  return file.preview === 'image' ? file.size <= 12 * 1024 * 1024 :
    file.preview === 'text' && file.size <= 1024 * 1024;
}

export function EvidencePreview({ file, url }: { file: Version; url: string }) {
  const t = useUiText();
  const active = useReviewActive();
  const [text, setText] = useState<string>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const path = url + '?preview=1';
  useEffect(() => {
    if (!active || file.preview !== 'text') return;
    const controller = new AbortController();
    // Treat delivered HTML, scripts and Markdown as plain text. A preview never
    // executes content, resolves references or loads third-party resources.
    fetch(path, { credentials: 'same-origin', signal: controller.signal }).then(async response => {
      if (!response.ok || Number(response.headers.get('content-length')) !== file.size) throw Error();
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== file.size || bytes.includes(0)) throw Error();
      const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!controller.signal.aborted) setText(content);
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  }, [active, path, file.preview, file.size, attempt]);
  return <section className="evidence-section evidence-preview" aria-label={t('预览此版本')}>
    {failed ? <p role="status">{t('无法预览此版本，请下载后查看。')}
      <button type="button" className="evidence-action" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>
        {t('重试')}
      </button>
    </p> : file.preview === 'image' ? <img src={path} alt={file.name} onError={() => setFailed(true)} /> :
      text === undefined ? <p role="status">{t('正在读取文件…')}</p> :
        text ? <pre dir="auto">{text}</pre> : <p>{t('文件为空。')}</p>}
  </section>;
}
