import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  File,
  FileCode2,
  FileImage,
  FileText,
  Folder,
  FolderOpen,
  Search,
  Table2,
  X,
} from 'lucide-react';
import { Action, useLabels } from './controls';
import { ext, join, name, parent, type FileSession, useResource } from './fileSession';

type Entry = { name: string; dir: boolean };
export type Directory = { entries: Entry[]; writable: boolean };
export function Glyph({ path }: { path: string }) {
  const type = ext(path);
  if (['png', 'jpg', 'jpeg', 'webp', 'svg', 'gif'].includes(type)) return <FileImage className="wb-image-icon" />;
  if (['ts', 'js', 'tsx', 'jsx', 'py', 'html', 'sh', 'c', 'cpp', 'rs', 'css', 'json', 'go', 'sql'].includes(type))
    return <FileCode2 className="wb-code-icon" />;
  if (['csv', 'tsv', 'xlsx'].includes(type)) return <Table2 className="wb-data-icon" />;
  return ['md', 'txt', 'pdf', 'docx'].includes(type) ? <FileText /> : <File />;
}

type TreeProps = { session: FileSession; base: string; directory: string; open: (path: string, line?: number) => void };
function FolderContent(props: TreeProps) {
  const { expanded, refresh } = props.session.get();
  const live = expanded.slice(-8).includes(props.directory);
  const state = useResource<Directory>(
    props.base + '?path=' + encodeURIComponent(props.directory),
    refresh,
    live ? 7000 : 0,
  );
  const t = useLabels();
  if (!state?.value || !state.value.entries.length)
    return (
      <div className="wb-tree-note" style={{ paddingLeft: props.directory.split('/').length * 14 + 28 }}>
        {state?.error ?? (state?.value ? t('空文件夹', 'Empty folder') : '…')}
      </div>
    );
  return <Tree {...props} entries={state.value.entries} />;
}

export function Tree({ session, base, directory, entries, open }: TreeProps & { entries: Entry[] }) {
  const { expanded, active, folder, tabs } = session.get();
  const [limit, more] = useState(200);
  const t = useLabels();
  const depth = directory ? directory.split('/').length : 0;
  return (
    <>
      {entries.slice(0, limit).map(({ name: file, dir }) => {
        const path = join(directory, file);
        const shown = expanded.includes(path);
        return (
          <React.Fragment key={path}>
            <button
              className="wb-node"
              title={path}
              data-path={path}
              aria-expanded={dir ? shown : undefined}
              aria-current={dir ? (folder === path ? 'location' : undefined) : path === active ? 'page' : undefined}
              style={{ paddingLeft: depth * 13 + (dir ? 4 : 23) }}
              onClick={() => {
                if (!dir) {
                  open(path);
                  return;
                }
                session.update({
                  folder: shown ? parent(path) : path,
                  expanded: shown ? expanded.filter((p) => p !== path) : [...expanded, path],
                });
              }}
            >
              {dir ? (
                <>
                  {shown ? <ChevronDown /> : <ChevronRight />}
                  {shown ? <FolderOpen /> : <Folder />}
                </>
              ) : (
                <Glyph path={path} />
              )}
              <span className="wb-grow">{file}</span>
              {tabs.some((tab) => tab.path === path && tab.draft) && <i className="wb-dirty" />}
            </button>
            {dir && shown && <FolderContent {...{ session, base, directory: path, open }} />}
          </React.Fragment>
        );
      })}
      {entries.length > limit && (
        <button className="wb-more" onClick={() => more(limit + 200)}>
          {t('显示更多', 'Show more')} ({entries.length - limit})
        </button>
      )}
    </>
  );
}

type Hit = { path: string; line?: number; snippet?: string };
type Matches = { files?: Hit[]; results?: Hit[]; truncated: boolean };
export function QuickOpen({
  query,
  setQuery,
  base,
  index,
  refresh,
  open,
  close,
}: {
  base: string;
  index: string;
  query: string;
  setQuery: (value: string) => void;
  refresh: number;
  open: TreeProps['open'];
  close: () => void;
}) {
  const t = useLabels();
  const [debounced, search] = useState('');
  const [content, mode] = useState(false);
  const [selected, choose] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => search(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);
  const url = content
    ? debounced && debounced === query.trim()
      ? base + '?view=search&q=' + encodeURIComponent(debounced)
      : ''
    : index;
  const state = useResource<Matches>(url, refresh, 0);
  const q = query.toLowerCase().trim();
  const hits = content
    ? (state?.value?.results ?? [])
    : (state?.value?.files ?? [])
        .filter((h) => h.path.toLowerCase().includes(q))
        .sort(
          (a, b) =>
            Number(name(b.path).toLowerCase().startsWith(q)) - Number(name(a.path).toLowerCase().startsWith(q)) ||
            a.path.localeCompare(b.path),
        );
  const show = hits.slice(0, 150);
  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' });
  }, [selected]);
  return (
    <div
      className="wb-shade"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close();
      }}
    >
      <div
        className="wb-quick"
        role="dialog"
        aria-label={t('快速打开', 'Quick open')}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') {
            e.preventDefault();
            close();
          }
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            if (show.length) choose((selected + (e.key === 'ArrowDown' ? 1 : -1) + show.length) % show.length);
          }
          if (e.key === 'Enter' && e.target === input.current) {
            e.preventDefault();
            current.current?.click();
          }
        }}
      >
        <div className="wb-bar wb-find">
          <Search size={15} />
          <input
            ref={input}
            autoFocus
            maxLength={128}
            placeholder={
              content ? t('搜索文件内容', 'Search file contents') : t('按文件名或路径查找', 'Find by name or path')
            }
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              choose(0);
            }}
          />
          <Action label={t('关闭搜索', 'Close search')} onClick={close}>
            <X />
          </Action>
        </div>
        <div className="wb-bar wb-kind">
          {[t('文件', 'Files'), t('内容', 'Contents')].map((label, i) => (
            <button
              key={label}
              aria-pressed={content === !!i}
              onClick={() => {
                mode(!!i);
                choose(0);
                input.current?.focus();
              }}
            >
              {label}
            </button>
          ))}
          <div className="wb-grow" />
          {state?.value && (state.value.truncated || hits.length > 150) && t('部分结果', 'Partial results')}
          {state?.value && show.length}
        </div>
        <div className="wb-hits">
          {!show.length && (
            <div className="wb-empty">
              {state?.error ||
                (content && !q
                  ? t('输入要查找的内容', 'Enter search text')
                  : state?.value
                    ? t('无匹配结果', 'No matches')
                    : t('正在查找…', 'Searching…'))}
            </div>
          )}
          {show.map(({ path, line, snippet }, i) => (
            <button
              key={path + ':' + line}
              ref={selected === i ? current : undefined}
              aria-pressed={selected === i}
              onClick={() => {
                open(path, line);
                close();
              }}
            >
              <Glyph path={path} />
              <span className="wb-grow">
                {name(path)}
                {line && ':' + line}
                <small>{parent(path)}</small>
                {snippet && <code>{snippet}</code>}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
