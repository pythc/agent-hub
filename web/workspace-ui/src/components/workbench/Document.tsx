import React, { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Code2,
  Copy,
  Download,
  Ellipsis,
  Eye,
  File,
  FolderOpen,
  Pencil,
  Quote,
  Save,
  Search,
  Trash2,
  WrapText,
} from 'lucide-react';
import { command, WorkspaceRequestError } from '../../live/api';
import { Action, copy, quote, useLabels } from './controls';
import { ext, type DocumentFile, type FileSession, type FileTab, useResource } from './fileSession';
import type { Insert } from './Panels';
import type { Selection, EditorActions } from './Editor';

const Editor = lazy(() => import('./Editor'));
const PdfPreview = lazy(() => import('./PdfPreview'));
const Preview = lazy(() => import('./Preview'));

function size(bytes: number) {
  return bytes < 1024
    ? bytes + ' B'
    : bytes < 1048576
      ? (bytes / 1024).toFixed(1) + ' KB'
      : (bytes / 1048576).toFixed(1) + ' MB';
}
export type EditAction = 'copy' | 'move' | 'remove' | 'saveAs';
type Props = {
  base: string;
  ready: boolean;
  reveal: string;
  session: FileSession;
  tab: FileTab;
  insert: Insert;
  act: (action: EditAction, revision?: string) => void;
  report: (s: string) => void;
};
export default function Document({ base, ready, reveal, session, tab, insert, act, report }: Props) {
  const t = useLabels();
  const { path, draft } = tab;
  const uri = base + '?path=' + encodeURIComponent(path);
  const refresh = session.get().refresh;
  const state = useResource<DocumentFile>(ready ? uri + '&view=file' : '', refresh, 3500, true);
  const file = state?.value;
  const suffix = ext(path);
  const table = ['csv', 'tsv'].includes(suffix);
  const previewable = !file?.truncated && (table || ['md', 'markdown'].includes(suffix));
  const preview = (tab.preview ?? previewable) && previewable && !draft?.text.includes('\0');
  const [wrap, setWrap] = useState(false);
  const [selection, select] = useState<Selection>();
  const [saving, setSaving] = useState(false);
  const [resetCount, bumpReset] = useState(0);
  const [saved, setSaved] = useState<{ revision: string; text: string; previous: string; editorId: string }>();
  const actions = useRef<EditorActions>();
  const menu = useRef<HTMLDetailsElement>(null);
  const [compare, showDisk] = useState(false);
  const recent = saved && saved.previous === file?.revision ? saved : undefined;
  const revision = recent?.revision ?? file?.revision;
  const original = recent?.text ?? file?.text;
  const source = draft?.text ?? original;
  // A late clipboard write belongs to its document and revision only.
  const copyAttempt = useRef(0);
  useLayoutEffect(() => () => { copyAttempt.current++; }, [source, revision, refresh]);
  const copyText = (text: string) => {
    const attempt = ++copyAttempt.current;
    report('');
    void copy(text, (message) => {
      if (copyAttempt.current === attempt) report(message);
    }, t);
  };
  const conflict = !!draft && !!state && revision !== draft.revision;
  const mixed = !!original && new Set(original.match(/\r\n|\r|\n/g)).size > 1;
  const readOnly = !file?.writable || mixed || !!file?.truncated;
  const liveRevision = draft?.revision ?? revision ?? '';
  const editorId = saved?.revision === liveRevision ? saved.editorId : liveRevision;
  const save = async () => {
    const pending = session.get().tabs.find((item) => item.path === path)?.draft;
    if (readOnly || conflict || !pending || saving) return;
    setSaving(true);
    try {
      const result = await command<{ revision: string }>(base, {
        action: 'save',
        path,
        revision: pending.revision,
        text: pending.text,
      });
      setSaved({ revision: result.revision, text: pending.text, previous: pending.revision, editorId });
      const now = session.get().tabs.find((item) => item.path === path);
      if (now && now.position === tab.position) {
        const text = now.draft?.text ?? pending.original;
        session.patch(path, {
          draft:
            text === pending.text
              ? undefined
              : { revision: result.revision, original: pending.text, text, bom: pending.bom },
        });
      }
    } catch (e) {
      report(
        e instanceof WorkspaceRequestError && e.code === 'file_conflict'
          ? t('文件已更改，草稿已保留。', 'File changed. Draft retained.')
          : (e as Error).message,
      );
    } finally {
      session.reload();
      setSaving(false);
    }
  };
  const reset = () => {
    if (!confirm(t('丢弃当前草稿并重新读取磁盘文件？', 'Discard your draft and reload from disk?'))) return;
    session.patch(path, { draft: undefined });
    showDisk(false);
    setSaved(undefined);
    bumpReset((n) => n + 1);
    session.reload();
  };
  const edit = (text: string) => {
    const baseText = draft?.original ?? original;
    const version = draft?.revision ?? revision;
    if (baseText === undefined || !version) return;
    session.patch(path, {
      draft:
        baseText === text ? undefined : { text, revision: version, original: baseText, bom: draft?.bom ?? file?.bom },
    });
  };
  useEffect(() => {
    const outside = (e: Event) => {
      if (menu.current && !menu.current.contains(e.target as Node)) menu.current.open = false;
    };
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, []);
  const cite = () => {
    const s = actions.current?.selection();
    if (!s?.text) return insert('@' + path);
    const label =
      '@' +
      path +
      '#L' +
      s.from +
      (s.to === s.from ? '' : '-L' + s.to) +
      (s.text.length > 8192 ? t(' · 节选', ' · excerpt') : '');
    insert(quote(label, s.text.slice(0, 8192)));
  };
  const download = uri + '&view=download';
  const raw = uri + '&view=raw&revision=' + revision;
  const canTransfer = file && file.size <= 16 * 1024 * 1024;
  const mutable = file?.writable && !draft && !saving;
  const code = source !== undefined && !preview && !compare;
  const loading = <div className="wb-empty">{t('正在打开…', 'Opening…')}</div>;
  return (
    <>
      <div
        className="wb-bar wb-path"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && menu.current?.open) {
            e.preventDefault();
            menu.current.open = false;
          }
        }}
      >
        <button
          className="wb-grow"
          title={t('复制相对路径', 'Copy relative path') + ' · ' + path}
          onClick={() => copyText(path)}
        >
          <bdi>{path}</bdi>
        </button>
        {code && (
          <Action label={t('文件内查找', 'Find in file')} onClick={() => actions.current?.find()}>
            <Search />
          </Action>
        )}
        {previewable && source !== undefined && (
          <Action
            label={preview ? t('显示源码', 'Show source') : t('预览', 'Preview')}
            onClick={() => {
              session.patch(path, { preview: !preview });
              showDisk(false);
            }}
          >
            {preview ? <Code2 /> : <Eye />}
          </Action>
        )}
        {source !== undefined && !readOnly && (
          <Action
            label={t('保存文件', 'Save file')}
            disabled={!draft || saving || conflict}
            onClick={() => void save()}
          >
            <Save />
          </Action>
        )}
        <Action
          label={code && selection?.text ? t('引用选区', 'Quote selection') : t('引用文件路径', 'Quote path')}
          disabled={!file && !draft}
          onClick={cite}
        >
          <Quote />
        </Action>
        <details ref={menu}>
          <summary className="wb-icon" aria-label={t('文件操作', 'File actions')} title={t('文件操作', 'File actions')}>
            <Ellipsis />
          </summary>
          <div
            className="wb-menu"
            onClick={(e) => {
              if ((e.target as Element).closest('button,a')) menu.current!.open = false;
            }}
          >
            {code && (
              <button onClick={() => actions.current?.goto()}>
                <Code2 />
                {t('跳转到行', 'Go to line')}
              </button>
            )}
            {code && (
              <button aria-pressed={wrap} onClick={() => setWrap(!wrap)}>
                <WrapText />
                {t('自动换行', 'Word wrap')}
              </button>
            )}
            <button onClick={() => copyText(path)}>
              <Copy />
              {t('复制相对路径', 'Copy relative path')}
            </button>
            {source !== undefined && (
              <button onClick={() => copyText(source)}>
                <Copy />
                {file?.truncated && !draft ? t('复制预览', 'Copy preview') : t('复制全文', 'Copy contents')}
              </button>
            )}
            {canTransfer && (
              <a href={download} download>
                <Download />
                {t('下载磁盘版本', 'Download saved file')}
              </a>
            )}
            {file?.reveal && (
              <button onClick={() => void command(reveal, { path }).catch((e) => report(e.message))}>
                <FolderOpen />
                {t('在访达中显示', 'Show in Finder')}
              </button>
            )}
            {draft && (
              <button disabled={saving} onClick={() => act('saveAs')}>
                <Save />
                {t('草稿另存为', 'Save draft as')}
              </button>
            )}
            {draft && (
              <button disabled={saving} onClick={reset}>
                <Trash2 />
                {t('丢弃草稿', 'Discard draft')}
              </button>
            )}
            {file?.writable && (
              <>
                <hr />
                <button disabled={!mutable} onClick={() => act('move', revision!)}>
                  <Pencil />
                  {t('重命名或移动', 'Rename or move')}
                </button>
                <button disabled={!mutable || !canTransfer} onClick={() => act('copy', revision!)}>
                  <Copy />
                  {t('创建副本', 'Duplicate')}
                </button>
                <button disabled={!mutable} className="wb-danger" onClick={() => act('remove', revision!)}>
                  <Trash2 />
                  {t('删除文件', 'Delete file')}
                </button>
              </>
            )}
          </div>
        </details>
      </div>
      {file?.truncated && source !== undefined && (
        <div className="wb-alert">{t('只读预览 · 仅前 512 KiB', 'Read-only preview · first 512 KiB')}</div>
      )}
      {conflict && (
        <div className="wb-alert" role="alert">
          <span>
            {file
              ? t('磁盘文件已更改，草稿已保留。', 'File changed on disk. Draft retained.')
              : t('无法读取磁盘文件，草稿已保留。', 'File unavailable. Draft retained.')}
          </span>
          {original !== undefined && (
            <button onClick={() => showDisk(!compare)}>
              {compare ? t('看草稿', 'Draft') : t('看磁盘版', 'On disk')}
            </button>
          )}
          <button onClick={() => act('saveAs')}>{t('另存为', 'Save as')}</button>
          <button onClick={reset}>{t('丢弃草稿', 'Discard')}</button>
        </div>
      )}
      <Suspense fallback={loading}>
        {compare && original !== undefined ? (
          <pre className="wb-output">{original}</pre>
        ) : source !== undefined ? (
          preview ? (
            <Preview text={source} table={table} position={tab.position} />
          ) : (
            <Editor
              key={resetCount + ':' + editorId}
              tab={tab}
              actions={actions}
              select={select}
              readOnly={readOnly && !draft}
              wrap={wrap}
              source={source}
              edit={edit}
              save={() => void save()}
            />
          )
        ) : !state ? (
          loading
        ) : state.error ? (
          <div className="wb-empty" role="alert">
            {t('文件不可用或已无权查看。', 'File unavailable or access has changed.')}
            <button onClick={session.reload}>{t('重试', 'Retry')}</button>
          </div>
        ) : canTransfer && file?.type?.startsWith('image/') ? (
          <div className="wb-image">
            <img alt={path} src={raw} />
          </div>
        ) : canTransfer && file?.type === 'application/pdf' ? (
          <PdfPreview key={revision} url={download} />
        ) : (
          <div className="wb-empty">
            <File size={24} />
            {file && file.size > 524288
              ? t('文件过大，无法在线编辑', 'Too large to edit here')
              : t('不支持预览此格式', 'Preview unavailable')}
            {canTransfer ? (
              <a href={download} download>
                {t('下载文件', 'Download file')}
              </a>
            ) : (
              t('传输上限 16 MB', '16 MB transfer limit')
            )}
          </div>
        )}
      </Suspense>
      <div className="wb-bar wb-status">
        <span className="wb-grow">
          {saving
            ? t('保存中…', 'Saving…')
            : draft
              ? t('未保存', 'Unsaved')
              : mixed
                ? t('混合换行 · 只读', 'Mixed line endings · Read-only')
                : readOnly && file
                  ? t('只读', 'Read-only')
                  : code && selection
                    ? t('行 ', 'Ln ') + selection.from + t('，列 ', ', Col ') + selection.col
                    : ''}
        </span>
        {code && (
          <span>
            UTF-8{file?.bom ? ' BOM' : ''} · {source?.includes('\r\n') ? 'CRLF' : 'LF'}
          </span>
        )}
        {file && <span>{size(file.size)}</span>}
      </div>
    </>
  );
}
