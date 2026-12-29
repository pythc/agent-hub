import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import Papa from 'papaparse';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Action, useLabels } from './controls';

export default function Preview({ text, table, position }: {
  text: string;
  table: boolean;
  position: { previewTop?: number };
}) {
  const article = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (article.current) article.current.scrollTop = position.previewTop ?? 0;
  }, [position, table]);
  if (!table)
    return (
      <article ref={article} className="wb-markdown" onScroll={(e) => { position.previewTop = e.currentTarget.scrollTop; }}>
        <Markdown
          remarkPlugins={[remarkGfm]}
          components={{
            img: ({ alt }) => <i>{alt}</i>,
            a: ({ href, children }) =>
              /^https?:\/\//i.test(href ?? '') ? (
                <a href={href} target="_blank" rel="noopener noreferrer">
                  {children}
                </a>
              ) : (
                <span>{children}</span>
              ),
          }}
        >
          {text}
        </Markdown>
      </article>
    );
  return <Table text={text} />;
}
function Table({ text }: { text: string }) {
  const t = useLabels();
  const [page, change] = useState(0);
  const data = useMemo(() => Papa.parse<string[]>(text, { skipEmptyLines: true }), [text]);
  const [head = [], ...rows] = data.data;
  const size = 80;
  return (
    <>
      <div className="wb-table">
        <table>
          <thead>
            <tr>
              <th>#</th>
              {head.slice(0, 80).map((v, i) => (
                <th key={i}>{v}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.slice(page * size, (page + 1) * size).map((row, i) => (
              <tr key={i}>
                <th>{page * size + i + 1}</th>
                {row.slice(0, 80).map((v, j) => (
                  <td key={j}>{v}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="wb-bar">
        <span className="wb-grow">
          {rows.length} {t('行', 'rows')} · {head.length} {t('列', 'columns')}
          {head.length > 80 && t('（仅前 80 列）', ' (first 80)')}
          {data.errors.length > 0 && t(' · 请核对原文', ' · Check source')}
        </span>
        <Action label={t('上一页', 'Previous page')} disabled={!page} onClick={() => change(page - 1)}>
          <ChevronLeft />
        </Action>
        {page + 1}/{Math.max(1, Math.ceil(rows.length / size))}
        <Action
          label={t('下一页', 'Next page')}
          disabled={(page + 1) * size >= rows.length}
          onClick={() => change(page + 1)}
        >
          <ChevronRight />
        </Action>
      </div>
    </>
  );
}
