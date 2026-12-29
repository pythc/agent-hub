import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import Markdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import { normalizeMath, remarkDisplayMath } from '../../../../shared/math';
import type { ChatMessageItem } from '../../data/bots';
import { CopyButton } from './CopyButton';
import { codeText, fadeDuration, fadeText, streamFrame, type StreamFrame } from './stream-fade';
import { InlineLink, workspaceReference, type OpenWorkspaceReference, type WorkspaceReference } from './InlineLink';
import './chat-markdown.css';

type Attachments = ChatMessageItem['attachments'];
type Typesetting = typeof import('./MathTypesetting');
let loaded: Typesetting | undefined;
let pending: Promise<Typesetting> | undefined;

// Let the parser identify real math (including math fences) instead of
// guessing from dollar amounts and escaped or code-quoted text. Ordinary
// messages never request the typesetter. Keep readable TeX on load failure.
function useTypesetting(text: string) {
  const root = useRef<HTMLDivElement>(null);
  const [engine, setEngine] = useState(() => loaded);
  useEffect(() => {
    if (engine || !root.current?.querySelector('.language-math, .math-inline, .math-display')) return;
    let current = true;
    pending ??= import('./MathTypesetting').then(module => (loaded = module));
    void pending.then(module => { if (current) setEngine(module); }, () => { pending = undefined; });
    return () => { current = false; };
  }, [text, engine]);
  return { root, plugins: engine?.plugins };
}

function attachedFile(url: string, reference: WorkspaceReference | undefined, files: Attachments) {
  const direct = files?.find(file => file.url === url || file.previewUrl === url);
  if (direct || !reference) return direct;
  const name = reference.path.split('/').at(-1);
  const matches = files?.filter(file => file.name === name);
  return matches?.length === 1 ? matches[0] : undefined;
}

function markdownUrl(url: string, key: string, files: Attachments) {
  const reference = workspaceReference(url);
  if (key === 'src') return attachedFile(url, reference, files)?.previewUrl ?? '';
  if (reference) {
    const delivery = reference.line === undefined ? attachedFile(url, reference, files)?.url : undefined;
    return delivery ?? url;
  }
  return defaultUrlTransform(url);
}

const renderCodeBlock: NonNullable<Components['pre']> = ({ node, children }) => {
  const code = node?.children[0];
  if (code?.type !== 'element' || code.tagName !== 'code') return <pre>{children}</pre>;
  const classes = code.properties.className;
  const language = Array.isArray(classes)
    ? classes.find((name): name is string => typeof name === 'string' && name.startsWith('language-'))?.slice(9)
    : undefined;
  if (language === 'math') return <pre tabIndex={0}>{children}</pre>;
  const value = codeText(code);
  return (
    <div className="roppo-markdown__code">
      <div className="roppo-markdown__code-header">
        <span>{language || '代码'}</span>
        {value && <CopyButton value={value} label="复制代码" />}
      </div>
      <pre tabIndex={0}>{children}</pre>
    </div>
  );
};

const renderTable: NonNullable<Components['table']> = ({ children }) => (
  <div className="roppo-markdown__table" role="region" aria-label="表格" tabIndex={0}>
    <table>{children}</table>
  </div>
);

function StreamInk({ at, children }: { at: number; children: ReactNode }) {
  // A closing Markdown delimiter can reparent text. Resume its original fade.
  const [delay] = useState(() => Math.min(0, at - performance.now()));
  return <span className="roppo-stream-ink" style={{ animationDelay: delay + 'ms', animationDuration: fadeDuration + 'ms' }}>
    {children}
  </span>;
}

const renderMark: NonNullable<Components['mark']> = ({ node, children, ...props }) => {
  const at = node?.properties.dataStreamAt;
  return typeof at === 'number' ? <StreamInk key={at} at={at}>{children}</StreamInk> : <mark {...props}>{children}</mark>;
};

export const ChatMarkdown = memo(function ChatMarkdown({
  text,
  streamStatus,
  files,
  openReference,
  reviewLinks,
  inertReferences,
}: {
  text: string;
  streamStatus?: string;
  files?: Attachments;
  openReference?: OpenWorkspaceReference;
  reviewLinks?: boolean;
  inertReferences?: boolean;
}) {
  const { root, plugins } = useTypesetting(text);
  const source = useMemo(() => normalizeMath(text), [text]);
  const [frame, setFrame] = useState<StreamFrame>();
  if (frame || streamStatus === 'streaming') {
    // Adjust the paint ranges before committing the new snapshot. An effect
    // here would flash the entire suffix at full contrast for one frame.
    const next = document.hidden || window.roppoAppearance?.motionPreference.matches
      ? undefined : streamFrame(frame, source, streamStatus, performance.now());
    if (next !== frame) setFrame(next);
  }
  useEffect(() => {
    if (!frame?.finished) return;
    const end = frame.batches.at(-1)!.at + fadeDuration;
    const timer = window.setTimeout(() => setFrame(undefined), Math.max(0, end - performance.now()));
    return () => window.clearTimeout(timer);
  }, [frame]);

  return (
    <div ref={root} className="roppo-markdown" data-revealing={streamStatus === 'streaming' || frame?.finished || undefined}>
      <Markdown
        remarkPlugins={[remarkGfm, remarkMath, remarkDisplayMath]}
        rehypePlugins={[
          ...(frame?.batches.length ? [fadeText(frame)] : []),
          ...(plugins ?? []),
        ]}
        urlTransform={(url, key) => inertReferences ? '' : markdownUrl(url, key, files)}
        components={{
          mark: renderMark,
          a: ({ href, children }) => (
            <InlineLink href={href} openReference={openReference} reviewLinks={reviewLinks}>{children}</InlineLink>
          ),
          img: ({ src, alt, title }) => src
            ? <img className="roppo-markdown__image" src={src} alt={alt ?? ''} title={title} loading="lazy" />
            : <span>{alt}</span>,
          pre: renderCodeBlock,
          table: renderTable,
        }}
      >
        {source}
      </Markdown>
    </div>
  );
});
