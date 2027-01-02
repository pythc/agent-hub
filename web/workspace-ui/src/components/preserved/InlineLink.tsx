import { type MouseEvent, type ReactNode } from 'react';
import { useOpenDiff } from '../../live/diff-navigation';
import { patchLink, type PatchLink } from '../../live/patch-view';
import { Atom, FileDiff, FileText, Globe, LayoutDashboard, Plug } from 'lucide-react';
import feishu from '../../assets/brands/feishu.ico';
import wecom from '../../assets/brands/wecom.ico';
import slack from '../../assets/brands/slack.png';
import dingtalk from '../../assets/brands/dingtalk.png';
import notion from '../../assets/brands/notion.ico';
import linear from '../../assets/brands/linear.svg';
import github from '../../assets/brands/github-black.svg';
import docker from '../../assets/brands/docker-docs.png';
import gitlab from '../../assets/brands/gitlab-docs.png';
import { referenceExtension, workspaceReference, type WorkspaceReference } from '../../../../shared/workspace-reference';

export { referenceExtension, workspaceReference, type WorkspaceReference };

export type OpenWorkspaceReference = (
  file: WorkspaceReference,
  opener?: HTMLElement
) => void;

const brandLogos: Record<string, string> = {
  feishu,
  wecom,
  dingtalk,
  notion,
  slack,
  linear,
  github,
};

export function AppBrand({
  id,
  kind,
  category,
  size,
}: {
  id?: string;
  kind?: string;
  category?: string;
  size: number;
}) {
  const key = kind ?? id?.replace(/^(?:roppo|agenthub)-/, '');
  const src = key && brandLogos[key];
  if (category === 'source' && src) {
    return (
      <span
        className="market-app-brand"
        style={{ width: size, height: size }}
        aria-hidden="true"
      >
        <img src={src} alt="" />
      </span>
    );
  }
  const Icon = category === 'source' ? Plug : LayoutDashboard;
  return <Icon size={size} aria-hidden="true" />;
}

const fileTypes: Record<string, { name: string; tone: string }> = {
  ts: { name: 'TS', tone: 'blue' },
  js: { name: 'JS', tone: 'amber' },
  css: { name: 'CSS', tone: 'blue' },
  scss: { name: 'CSS', tone: 'rose' },
  py: { name: 'PY', tone: 'blue' },
  go: { name: 'GO', tone: 'blue' },
  rs: { name: 'RS', tone: 'amber' },
  sh: { name: 'SH', tone: 'green' },
  json: { name: '{}', tone: 'amber' },
  md: { name: 'MD', tone: 'neutral' },
  tex: { name: 'TEX', tone: 'green' },
  sql: { name: 'SQL', tone: 'blue' },
  pdf: { name: 'PDF', tone: 'rose' },
  xlsx: { name: 'XLS', tone: 'green' },
  csv: { name: 'CSV', tone: 'green' },
  docx: { name: 'DOC', tone: 'blue' },
  patch: { name: 'GIT', tone: 'amber' },
};

export function FileMark({ path }: { path: string }) {
  const ext = referenceExtension(path);
  const type = ext ? fileTypes[ext] : undefined;
  if (ext === 'tsx' || ext === 'jsx') {
    return <Atom size={14} data-tone="blue" />;
  }
  return type ? (
    <span className="chat-link-extension" data-tone={type.tone} aria-hidden="true">
      {type.name}
    </span>
  ) : (
    <FileText size={14} />
  );
}

const brands = [
  ['github.com', 'github'],
  ['feishu.cn', 'feishu'],
  ['larksuite.com', 'feishu'],
  ['linear.app', 'linear'],
  ['notion.so', 'notion'],
  ['notion.site', 'notion'],
  ['slack.com', 'slack'],
] as const;

export function WebsiteMark({ host }: { host: string }) {
  const isDomain = (domain: string) =>
    host === domain || host.endsWith('.' + domain);
  const branded = brands.find(([domain]) => isDomain(domain));
  if (branded) {
    return <AppBrand category="source" kind={branded[1]} size={14} />;
  }
  if (isDomain('docker.com')) {
    return <img src={docker} alt="" width={14} height={14} />;
  }
  if (isDomain('gitlab.com')) {
    return <img src={gitlab} alt="" width={14} height={14} />;
  }
  if (isDomain('arxiv.org')) {
    return (
      <span className="chat-link-extension" data-tone="rose" aria-hidden="true">
        arX
      </span>
    );
  }
  return <Globe size={14} />;
}

function LinkContents({
  icon,
  children,
  lines,
}: {
  icon: ReactNode;
  children: ReactNode;
  lines?: string;
}) {
  return (
    <>
      <span className="chat-link-mark" aria-hidden="true">
        {icon}
      </span>
      <span className="chat-link-text">
        <span className="chat-link-label">{children}</span>
        {lines && <span className="chat-link-line"> {lines}</span>}
      </span>
    </>
  );
}

function ReviewLink({ target, children }: { target: PatchLink; children: ReactNode }) {
  const open = useOpenDiff();
  return <button type="button" className="chat-inline-link" title={target.patchId} onClick={() => open(target)}>
    <LinkContents icon={<FileDiff size={14} />}>{children}</LinkContents>
  </button>;
}

/**
 * Preserved InlineLink from Roppo:
 * Renders workspace file references (with extension mark & line range) and website references (with brand icon).
 */
export function InlineLink({
  href,
  children,
  openReference,
  reviewLinks,
}: {
  href?: string;
  children: ReactNode;
  openReference?: OpenWorkspaceReference;
  reviewLinks?: boolean;
}) {
  if (!href) return <span>{children}</span>;
  if (href.startsWith('#patch/')) {
    const link = reviewLinks && openReference && patchLink(href);
    return link ? <ReviewLink target={link}>{children}</ReviewLink> : <span>{children}</span>;
  }
  const reference = workspaceReference(href);
  if (reference) {
    if (!openReference) return <span>{children}</span>;
    const { path, line, endLine } = reference;
    const lines =
      line === undefined
        ? undefined
        : endLine && endLine !== line
          ? `第 ${line}–${endLine} 行`
          : `第 ${line} 行`;
    const open = (event: MouseEvent<HTMLButtonElement>) =>
      openReference(reference, event.currentTarget);
    return (
      <button
        type="button"
        className="chat-inline-link"
        title={path}
        onClick={open}
      >
        <LinkContents icon={<FileMark path={path} />} lines={lines}>
          {children}
        </LinkContents>
      </button>
    );
  }

  if (/^(?:https?:\/\/|\/\/)/i.test(href)) {
    let host: string;
    try {
      host = new URL(href.startsWith('//') ? 'https:' + href : href).hostname;
    } catch {
      return <span>{children}</span>;
    }
    return (
      <a
        className="chat-inline-link"
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={host}
      >
        <LinkContents icon={<WebsiteMark host={host} />}>
          {children}
        </LinkContents>
      </a>
    );
  }

  return (
    <a className="chat-inline-link" href={href}>
      {children}
    </a>
  );
}
