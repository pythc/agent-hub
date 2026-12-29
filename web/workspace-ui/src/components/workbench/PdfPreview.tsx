/// <reference types="vite/client" />
import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus } from 'lucide-react';
import { getDocument, GlobalWorkerOptions, type PDFDocumentProxy, type RenderTask } from 'pdfjs-dist';
import worker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { Action, useLabels } from './controls';

GlobalWorkerOptions.workerSrc = worker;

// Paint only the visible page. Do not embed user-controlled scripts, links or forms.
export default function PdfPreview({ url }: { url: string }) {
  const t = useLabels();
  const canvas = useRef<HTMLCanvasElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const [pdf, load] = useState<PDFDocumentProxy>();
  const [page, go] = useState(1);
  const [scale, zoom] = useState(1);
  const [width, resize] = useState(0);
  const [error, report] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let task: ReturnType<typeof getDocument> | undefined;
    const open = async () => {
      const response = await fetch(url, { signal, credentials: 'same-origin' });
      if (!response.ok) throw Error('HTTP ' + response.status);
      const data = await response.arrayBuffer();
      if (signal.aborted) return;
      task = getDocument({ data, maxImageSize: 16_777_216, useWasm: false, useSystemFonts: true });
      const doc = await task.promise;
      if (!signal.aborted) load(doc);
    };
    void open().catch((e) => {
      if (!signal.aborted) report(e.message);
    });
    const observer = new ResizeObserver(([entry]) => resize(Math.floor(entry.contentRect.width)));
    observer.observe(host.current!);
    return () => {
      observer.disconnect();
      controller.abort();
      void task?.destroy();
    };
  }, [url]);
  useEffect(() => {
    if (!pdf || !width) return;
    let rendering: RenderTask | undefined,
      alive = true;
    const render = async () => {
      const source = await pdf.getPage(page);
      if (!alive) return;
      const element = canvas.current!;
      const base = source.getViewport({ scale: 1 });
      const factor = Math.min(
        ((width * scale) / base.width) * Math.min(2, devicePixelRatio),
        Math.sqrt(8_000_000 / (base.width * base.height)),
        8192 / Math.max(base.width, base.height),
      );
      const viewport = source.getViewport({ scale: factor });
      element.width = Math.ceil(viewport.width);
      element.height = Math.ceil(viewport.height);
      element.style.width = Math.round(width * scale) + 'px';
      rendering = source.render({ canvas: element, viewport });
      await rendering.promise;
    };
    void render().catch((e) => {
      if (alive) report(e.message);
    });
    return () => {
      alive = false;
      rendering?.cancel();
    };
  }, [pdf, page, scale, width]);
  return (
    <>
      <div className="wb-pdf" ref={host}>
        {error ? (
          <div className="wb-empty">
            {t('预览失败', 'Preview unavailable')} · {error}
            <a href={url} download>
              {t('下载文件', 'Download file')}
            </a>
          </div>
        ) : pdf ? (
          <canvas ref={canvas} aria-label={'PDF · ' + page} />
        ) : (
          <div className="wb-empty">…</div>
        )}
      </div>
      {pdf && !error && (
        <div className="wb-bar">
          <Action label={t('上一页', 'Previous page')} disabled={page === 1} onClick={() => go(page - 1)}>
            <ChevronLeft />
          </Action>
          {page} / {pdf.numPages}
          <Action label={t('下一页', 'Next page')} disabled={page === pdf.numPages} onClick={() => go(page + 1)}>
            <ChevronRight />
          </Action>
          <span className="wb-grow" />
          <Action label={t('缩小', 'Zoom out')} disabled={scale <= 0.5} onClick={() => zoom(scale - 0.25)}>
            <Minus />
          </Action>
          {scale * 100}%
          <Action label={t('放大', 'Zoom in')} disabled={scale >= 3} onClick={() => zoom(scale + 0.25)}>
            <Plus />
          </Action>
        </div>
      )}
    </>
  );
}
