import React, { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import {
  ChevronLeft,
  ChevronsDownUp,
  FilePlus2,
  FolderOpen,
  FolderPlus,
  PanelLeft,
  RefreshCw,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { command, preferences, threadPath, WorkspaceRequestError } from '../../live/api';
import { Action, ResizeHandle, useLabels } from './controls';
import { join, name, parent, sessionFor, useResource } from './fileSession';
import { Glyph, QuickOpen, Tree, type Directory } from './Tree';
import Document, { type EditAction } from './Document';
import type { Insert, OpenFile } from './Panels';

type Operation = { action: EditAction | 'create' | 'mkdir' | 'rmdir'; path: string; revision?: string };
async function uploadBytes(file: File) {
  const reader = new FileReader();
  return new Promise<string>((resolve, reject) => {
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

export default function Files({
  thread,
  initial,
  quick,
  insert,
}: {
  thread: string;
  initial?: OpenFile;
  quick?: string;
  insert: Insert;
}) {
  const t = useLabels();
  const session = sessionFor(thread);
  const { tabs, active, folder, tree, expanded, refresh } = useSyncExternalStore(session.subscribe, session.get);
  const tab = tabs.find((item) => item.path === active);
  const base = threadPath(thread, '/workbench/explorer');
  const root = useResource<Directory>(base, refresh);
  const [width, setWidth] = useState(() => Number(preferences.read('tree-width', 176)) || 176);
  const [narrow, compact] = useState(false);
  const [browse, setBrowse] = useState(false);
  const [search, find] = useState(false);
  const [filter, setFilter] = useState('');
  const [operation, ask] = useState<Operation>();
  const [value, change] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, report] = useState('');
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const upload = useRef<HTMLInputElement>(null);
  const area = useRef<HTMLDivElement>(null);
  const selectedTab = useRef<HTMLDivElement>(null);
  const dragTab = useRef('');
  const showTree = !tab || (narrow ? browse : tree);
  const showDoc = tab && !(narrow && browse);
  const remove = operation?.action === 'remove' || operation?.action === 'rmdir';
  const canWrite = root?.value?.writable;
  const labels = {
    saveAs: t('草稿另存为', 'Save draft as'),
    create: t('新建文件', 'New file'),
    mkdir: t('新建文件夹', 'New folder'),
    move: t('重命名或移动', 'Rename or move'),
    copy: t('创建副本', 'Duplicate'),
    remove: t('删除文件', 'Delete file'),
    rmdir: t('删除空文件夹', 'Delete empty folder'),
  };
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => compact(entry.contentRect.width < 505));
    observer.observe(area.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (initial && initial.thread === thread && initial.token !== session.lastInitial) {
      session.lastInitial = initial.token;
      session.open(initial.path, initial.line, initial.endLine);
      setBrowse(false);
    }
    if (quick && session.lastQuick !== quick) {
      session.lastQuick = quick;
      find(true);
    }
  }, [thread, initial, quick, session]);
  useEffect(() => {
    selectedTab.current?.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [active, showDoc]);
  useEffect(() => {
    if (!message || operation) return;
    const timer = window.setTimeout(() => report(''), 5000);
    return () => clearTimeout(timer);
  }, [message, operation]);
  useEffect(() => {
    if (!operation || !input.current) return;
    input.current.focus();
    input.current.setSelectionRange(value.lastIndexOf('/') + 1, value.length);
  }, [operation]);
  const open = (path: string, line?: number) => {
    session.open(path, line);
    report('');
    setBrowse(false);
  };
  const start = (action: Operation['action'], revision?: string) => {
    report('');
    const path = action === 'rmdir' ? folder : active;
    change(
      action === 'mkdir' || action === 'create'
        ? join(folder, '')
        : action === 'copy' || action === 'saveAs'
          ? join(parent(path), 'copy-' + name(path))
          : path,
    );
    ask({ path, action, revision });
  };
  const failed = (e: unknown) => {
    const error = e as WorkspaceRequestError;
    report(
      error.code === 'file_exists'
        ? t(
            '名称已被占用、文件夹非空或有其他编辑正在进行。',
            'Name in use, folder not empty or another edit in progress.',
          )
        : error.code === 'file_conflict'
          ? t('文件已更改，请检查后重试。', 'File changed. Review and try again.')
          : error.message,
    );
  };
  const submit = async () => {
    if (busy || !operation) return;
    const { action, path } = operation;
    const other = action === 'move' || action === 'copy';
    if (!remove && tabs.some((item) => item.path === value && item.draft)) {
      report(t('目标文件有未保存的草稿', 'Unsaved draft at the destination'));
      return;
    }
    setBusy(true);
    try {
      if (action === 'saveAs') {
        const draft = session.get().tabs.find((item) => item.path === path)?.draft;
        if (!draft) throw Error(t('草稿已关闭', 'Draft closed'));
        const contents = new File([draft.bom ? '\uFEFF' : '', draft.text], name(value));
        await command(base, { action: 'create', path: value, base64: await uploadBytes(contents) });
        if (session.get().tabs.find((item) => item.path === path)?.draft === draft) session.close(path);
      } else await command(base, other ? { ...operation, to: value } : remove ? operation : { action, path: value });
      if ((action === 'move' || action === 'remove') && !session.get().tabs.find((item) => item.path === path)?.draft)
        session.close(path);
      if (action === 'rmdir')
        session.update({
          folder: parent(path),
          expanded: expanded.filter((p) => p !== path && !p.startsWith(path + '/')),
        });
      if (action === 'mkdir')
        session.update({ tree: true, folder: value, expanded: [...new Set([...expanded, value])] });
      else if (!remove) {
        open(value);
        if (action === 'create') session.patch(value, { preview: false });
      }
      ask(undefined);
      report('');
    } catch (e) {
      failed(e);
    } finally {
      setBusy(false);
      session.reload();
    }
  };
  const transfer = async (files: File[]) => {
    if (!canWrite || busy || !files.length) return;
    setBusy(true);
    let completed = 0;
    try {
      for (const file of files) {
        if (file.size > 16 * 1024 * 1024) throw Error(t('单个文件不能超过 16 MB', '16 MB limit per file'));
        const path = join(folder, file.name);
        await command(base, { action: 'create', path, base64: await uploadBytes(file) });
        completed++;
        if (files.length === 1) open(path);
      }
      report(t('已上传 ', 'Uploaded ') + completed);
    } catch (e) {
      report(t('已上传 ', 'Uploaded ') + completed + '/' + files.length + ' · ' + (e as Error).message);
    } finally {
      setBusy(false);
      session.reload();
    }
  };
  const close = (path: string) => {
    if (
      tabs.find((item) => item.path === path)?.draft &&
      !confirm(t('丢弃未保存的更改？', 'Discard unsaved changes?') + '\n' + path)
    )
      return;
    session.close(path);
  };
  return (
    <div
      ref={area}
      className="wb-files"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && operation && !busy) {
          e.preventDefault();
          ask(undefined);
          report('');
        }
      }}
      onDragOver={(e) => {
        if (canWrite && e.dataTransfer.types.includes('Files')) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        e.stopPropagation();
        setDragging(false);
        void transfer([...e.dataTransfer.files]);
      }}
    >
      <div className="wb-bar">
        {tab && (
          <Action
            label={t('切换文件树', 'Toggle file tree')}
            aria-pressed={showTree}
            onClick={() => (narrow ? setBrowse(!browse) : session.update({ tree: !tree }))}
          >
            {narrow && !browse ? <ChevronLeft /> : <PanelLeft />}
          </Action>
        )}
        <button
          className="wb-grow wb-folder"
          title={folder || t('工作区', 'Workspace')}
          onClick={() => {
            session.update({ folder: '', tree: true });
            setBrowse(true);
          }}
        >
          {folder ? name(folder) : t('工作区', 'Workspace')}
        </button>
        <Action label={t('快速打开', 'Quick open')} disabled={!root?.value} onClick={() => find(true)}>
          <Search />
        </Action>
        {canWrite && (
          <>
            <Action label={labels.create} disabled={busy} onClick={() => start('create')}>
              <FilePlus2 />
            </Action>
            <Action label={labels.mkdir} disabled={busy} onClick={() => start('mkdir')}>
              <FolderPlus />
            </Action>
            <Action label={t('上传文件', 'Upload files')} disabled={busy} onClick={() => upload.current?.click()}>
              <Upload />
            </Action>
            <input
              type="file"
              ref={upload}
              hidden
              multiple
              onChange={(e) => {
                void transfer(Array.from(e.currentTarget.files ?? []));
                e.currentTarget.value = '';
              }}
            />
          </>
        )}
        <Action label={t('刷新文件', 'Refresh files')} disabled={!root} onClick={() => {
          report('');
          session.reload();
        }}>
          <RefreshCw style={{ rotate: refresh * 360 + 'deg' }} />
        </Action>
      </div>
      {operation && (
        <form
          className="wb-operation"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <label>
            {labels[operation.action]}
            {remove ? ' · ' + operation.path : ''}
          </label>
          {!remove && (
            <input
              ref={input}
              required
              aria-label={t('工作区相对路径', 'Workspace-relative path')}
              value={value}
              disabled={busy}
              onChange={(e) => change(e.target.value)}
              placeholder={t('工作区相对路径', 'Workspace-relative path')}
            />
          )}
          <div>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                ask(undefined);
                report('');
              }}
            >
              {t('取消', 'Cancel')}
            </button>
            <button className={remove ? 'wb-danger' : 'wb-primary'} disabled={busy || !value}>
              {remove ? t('确认删除', 'Confirm deletion') : t('确认', 'Confirm')}
            </button>
          </div>
        </form>
      )}
      {(message || root?.error) && (
        <div className="wb-alert" role={root?.error ? 'alert' : 'status'}>
          <span>{root?.error ? t('文件列表不可用或访问权限已变更。', 'The file list is unavailable or access has changed.') : message}</span>
          {!root?.error && message && (
            <Action label={t('关闭', 'Dismiss')} onClick={() => report('')}>
              <X />
            </Action>
          )}
        </div>
      )}
      {!root?.error && <div className="wb-body">
        {showTree && (
          <div className="wb-tree" style={showDoc ? { width, maxWidth: '44%' } : { flex: 1 }}>
            <div className="wb-tree-title">
              <span className="wb-grow">
                {t('文件', 'Files')}
                {root?.value && !canWrite ? t(' · 只读', ' · Read-only') : ''}
              </span>
              {folder && canWrite && (
                <Action label={labels.rmdir} disabled={busy} onClick={() => start('rmdir')}>
                  <Trash2 />
                </Action>
              )}
              {!!expanded.length && (
                <Action
                  label={t('全部折叠', 'Collapse all')}
                  onClick={() => session.update({ expanded: [], folder: '' })}
                >
                  <ChevronsDownUp />
                </Action>
              )}
            </div>
            <div
              className="wb-nodes"
              onKeyDown={(e) => {
                const el = e.target as HTMLElement;
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault();
                  const nodes = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('.wb-node')];
                  nodes[nodes.indexOf(el as HTMLButtonElement) + (e.key === 'ArrowDown' ? 1 : -1)]?.focus();
                }
                if (
                  (e.key === 'ArrowRight' && el.getAttribute('aria-expanded') === 'false') ||
                  (e.key === 'ArrowLeft' && el.getAttribute('aria-expanded') === 'true')
                )
                  el.click();
              }}
            >
              {!root ? (
                <div className="wb-empty">…</div>
              ) : root.value?.entries.length ? (
                <Tree entries={root.value.entries} directory="" session={session} base={base} open={open} />
              ) : (
                !root.error && (
                  <div className="wb-empty">
                    <FolderOpen size={25} strokeWidth={1.4} />
                    {t('工作区里还没有文件', 'No files yet')}
                    {canWrite && (
                      <button className="wb-primary" onClick={() => upload.current?.click()}>
                        {t('选择或拖入文件', 'Choose or drop files')}
                      </button>
                    )}
                  </div>
                )
              )}
            </div>
            {showDoc && (
              <ResizeHandle
                label={t('调整文件树宽度', 'Resize file tree')}
                value={width}
                change={(v) => {
                  const w = Math.round(Math.min(400, Math.max(112, v)));
                  setWidth(w);
                  preferences.write('tree-width', w);
                }}
              />
            )}
          </div>
        )}
        {tab && (
          <div className="wb-doc" hidden={!showDoc}>
            <div className="wb-tabs wb-doc-tabs">
              {tabs.map((item) => (
                <div
                  key={item.path}
                  ref={item === tab ? selectedTab : undefined}
                  data-active={item === tab}
                  draggable
                  onDragStart={(e) => {
                    dragTab.current = item.path;
                    e.dataTransfer.setData('text/plain', item.path);
                  }}
                  onDragEnd={() => {
                    dragTab.current = '';
                  }}
                  onDragOver={(e) => {
                    if (dragTab.current) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    const source = tabs.find((row) => row.path === dragTab.current);
                    if (!source || source === item) return;
                    e.preventDefault();
                    const next = tabs.filter((row) => row !== source);
                    next.splice(tabs.indexOf(item), 0, source);
                    session.update({ tabs: next });
                  }}
                >
                  <button title={item.path} aria-pressed={item === tab} onClick={() => open(item.path)}>
                    <Glyph path={item.path} />
                    <span>{name(item.path)}</span>
                  </button>
                  <Action label={t('关闭 ', 'Close ') + item.path} onClick={() => close(item.path)}>
                    {item.draft ? <i className="wb-dirty" /> : <X />}
                  </Action>
                </div>
              ))}
            </div>
            <Document
              key={active}
              ready={!!root?.value}
              {...{ tab, session, base, insert, report }}
              reveal={threadPath(thread, '/workbench/reveal')}
              act={start}
            />
          </div>
        )}
      </div>}
      {search && !!root?.value && (
        <QuickOpen
          query={filter}
          setQuery={setFilter}
          base={base}
          index={threadPath(thread, '/workbench/files')}
          refresh={refresh}
          open={open}
          close={() => find(false)}
        />
      )}
      {dragging && <div className="wb-drop">{t('上传到 ', 'Upload to ') + (folder || '/')}</div>}
    </div>
  );
}
