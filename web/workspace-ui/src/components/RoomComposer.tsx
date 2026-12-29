import { AtSign, LockKeyhole, Paperclip, X } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { SendShortcut } from '../../../shared/send-shortcut';
import { chat, request, WorkspaceRequestError } from '../live/api';
import type { Attachment, RoomPost, RoppoRoomView } from '../live/contracts';
import { useInterfacePreferences } from '../live/interfacePreferences';
import { checkDraft, matchesQuote, type DraftQuote, type RoomDrafts } from '../live/room-drafts';
import { ChatComposerInput, ChatComposerSend, isComposerSend } from './ChatComposer';

type Message = RoppoRoomView['messages'][number];

// A quote selected in paged history may be outside the latest 50 messages.
// Resolve exactly that page, never a saved body or an adjacent message.
function useDraftQuote(view: RoppoRoomView, quote: DraftQuote | undefined, retry: number) {
  const { id, memberRevision } = view.room;
  const current = quote && view.messages.find(message => matchesQuote(quote, message));
  const earlier = quote && !current && view.before && quote.sequence < view.before ? quote : undefined;
  const [page, setPage] = useState<{ source: DraftQuote; revision?: string; message?: Message; failed?: boolean }>();
  useEffect(() => {
    setPage(undefined);
    if (!earlier) return;
    const controller = new AbortController();
    request<RoppoRoomView>(chat + '/roppos/' + id + '?before=' + (earlier.sequence + 1), { signal: controller.signal })
      .then(result => {
        if (controller.signal.aborted) return;
        const valid = result.room.id === id && result.room.kind === 'group' && result.room.memberRevision === memberRevision;
        setPage({ source: earlier, revision: memberRevision,
          message: valid ? result.messages.find(message => matchesQuote(earlier, message)) : undefined });
      }).catch(() => {
        if (!controller.signal.aborted) setPage({ source: earlier, revision: memberRevision, failed: true });
      });
    return () => controller.abort();
  }, [earlier, id, memberRevision, retry]);
  const resolved = earlier && page?.source === earlier && page.revision === memberRevision ? page : undefined;
  return { message: current ?? resolved?.message, loading: !!earlier && !resolved, failed: resolved?.failed };
}

export function RoomComposer({ view, sendShortcut, drafts, onSend, onError }: {
  view: RoppoRoomView; sendShortcut: SendShortcut; drafts: RoomDrafts;
  onSend: (input: RoomPost) => Promise<void>; onError: (e: unknown) => void;
}) {
  const { room } = view;
  const { language } = useInterfacePreferences();
  const label = (zh: string, en: string) => language === 'en' ? en : zh;
  const url = chat + '/roppos/' + room.id + '/attachments';
  const snapshot = useSyncExternalStore(drafts.subscribe, () => drafts.read(room.id));
  const { text, picked, privateReply, pending, quote } = snapshot;
  const [editing, setEditing] = useState(false);
  const [files, setFiles] = useState<Attachment[] | null>();
  const [retry, setRetry] = useState(0);
  const field = useRef<HTMLTextAreaElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const previousQuote = useRef(quote);
  const tag = text.match(/(?:^|\s)[@＠]([^，,、。！？\s]*)$/u);
  const members = [{ id: 'everyone', name: '所有人', unavailable: false }, ...room.members];
  const shown = members.filter(m => !tag?.[1] || [m.name, m.id].join(' ').toLowerCase().includes(tag[1].toLowerCase()));
  const menu = (editing || !!tag) && !quote;
  const { stale, invalidRecipient, invalidSender, privateTarget, changedFiles } = checkDraft(room, snapshot, files ?? undefined);
  const source = useDraftQuote(view, invalidSender ? undefined : quote, retry);
  const invalidQuote = !!quote && !source.message;
  const canSend = files && !pending && !stale && !invalidQuote && !invalidRecipient && !changedFiles &&
    (!privateReply || privateTarget) && !(menu && tag) && (!!text.trim() || !!files.length);
  useEffect(() => {
    if (pending) return;
    const controller = new AbortController();
    setFiles(undefined);
    request<{ attachments: Attachment[] }>(url, { signal: controller.signal, cache: 'no-store' }).then(result => {
      if (!controller.signal.aborted) setFiles(result.attachments);
    }).catch(() => { if (!controller.signal.aborted) setFiles(null); });
    return () => controller.abort();
  }, [url, pending, retry]);
  useEffect(() => {
    if (quote && previousQuote.current !== quote) { setEditing(false); field.current?.focus(); }
    previousQuote.current = quote;
  }, [quote]);
  const submit = () => {
    if (!canSend || !files) return;
    void drafts.run(room, snapshot, async () => {
      await onSend({
        text: text.trim(), memberRevision: snapshot.memberRevision,
        ...(privateReply && { privateReply: true as const }),
        ...(quote ? { replyTo: quote.id } : picked.includes('everyone') ? { everyone: true } : picked.length ? { mentions: picked } : {}),
        ...(files.length ? { attachments: files.map(f => f.id) } : {}),
      });
      setEditing(false);
      return 'sent';
    }).catch(error => {
      if (error instanceof WorkspaceRequestError && error.code === 'roppo_message_missing') setRetry(v => v + 1);
      onError(error);
    });
  };
  const toggle = (id: string) => {
    if (privateReply && id === 'everyone') return;
    drafts.edit(room, {
      picked: picked.includes(id) ? picked.filter(v => v !== id)
        : id === 'everyone' || privateReply ? [id] : [...picked.filter(v => v !== 'everyone'), id],
      ...(tag && { text: text.slice(0, tag.index).trimEnd() }),
    });
    setEditing(false);
    field.current?.focus();
  };
  const upload = (entries: File[]) => void drafts.run(room, snapshot, async () => {
    const ids = [...snapshot.files];
    for (const file of entries) {
      const item = await request<Attachment>(url + '/' + crypto.randomUUID() + '?name=' + encodeURIComponent(file.name), {
        method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file,
      });
      ids.push(item.id);
    }
    return { files: ids };
  }).catch(onError);
  const reviewFiles = !invalidRecipient && !invalidQuote && (!privateReply || privateTarget);
  const hint = stale ? label('群成员已变化，请核对提问的可见范围', 'Group changed. Check who can see the question')
    : invalidRecipient ? label('请移除已离群或不可用的收件人。', 'Remove members who have left or are unavailable.')
    : source.loading ? label('正在核对引用…', 'Checking the quote…')
    : source.failed ? label('无法核对引用。', 'Unable to verify the quote.')
    : invalidQuote ? label('引用已失效，请移除或重新选择。', 'Remove or replace this unavailable quote.')
    : privateReply && !privateTarget ? label('请指定一位助理，或关闭私信回复。', 'Choose one assistant or turn off private replies.')
    : files === null ? label('无法核对群文件。', 'Unable to check group files.')
    : changedFiles ? label('附件已变化，请核对后再发送。', 'Review the changed files before sending.') : '';
  return <div className="chat-composer room-composer"
    onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); upload(Array.from(e.dataTransfer.files)); }}>
    {menu && <div className="room-picker">
      {shown.map(m => <button key={m.id} disabled={pending || m.unavailable || (privateReply && m.id === 'everyone')}
        type="button" onClick={() => toggle(m.id)}>
        <span>@{m.name}</span><small>{m.unavailable ? '已不可用' : m.id === 'everyone' ? 'everyone' : m.id.slice(0, 6)}</small>
      </button>)}
      {!shown.length && <p>未找到匹配的群成员</p>}
    </div>}
    <div className="chat-composer-frame">
      {!pending && hint && <div className="room-draft-notice" role="status">
        <span>{hint}{stale && ' · ' + room.members.map(m => m.name).join('、')}</span>
        {stale ? <button type="button" onClick={() => drafts.edit(room, { memberRevision: room.memberRevision })}>
          {label('确认成员', 'Confirm members')}</button>
          : source.failed || (reviewFiles && files === null) ? <button type="button" onClick={() => setRetry(v => v + 1)}>{label('重试', 'Retry')}</button>
          : reviewFiles && changedFiles && files && <button type="button" onClick={() => drafts.edit(room, { files: files.map(f => f.id) })}>
            {label('确认附件', 'Confirm files')}</button>}
      </div>}
      <div className="room-chips">
        {quote && <button disabled={pending} type="button" onClick={() => drafts.edit(room, { quote: undefined })}>
          <span>{source.message ? '回复 ' + source.message.sender?.name + ' · ' + source.message.text.slice(0, 64)
            : source.loading || source.failed ? label('引用消息', 'Quote') : label('失效引用', 'Unavailable quote')}</span><X size={13} />
        </button>}
        {picked.map(id => <button type="button" key={id} disabled={pending} onClick={() => toggle(id)}>
          <span>@{members.find(m => m.id === id)?.name ?? '已离群'}</span><X size={13} />
        </button>)}
        {files?.map(file => <button type="button" key={file.id} disabled={pending} onClick={() => void drafts.run(room, snapshot, async () => {
          await request(url + '/' + file.id, { method: 'DELETE' });
          return { files: snapshot.files.filter(id => id !== file.id) };
        }).catch(onError)}><span>{file.name}</span><X size={13} /></button>)}
      </div>
      <ChatComposerInput inputRef={field} aria-label="群聊消息" placeholder={'给 ' + room.title + ' 发消息，输入 @ 选择助理'}
        readOnly={pending} value={text} onChange={e => drafts.edit(room, { text: e.target.value })}
        onPaste={e => { if (e.clipboardData.files.length) { e.preventDefault(); upload(Array.from(e.clipboardData.files)); } }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
          if (menu && event.key === 'Escape') {
            if (tag) drafts.edit(room, { text: text.slice(0, tag.index).trimEnd() });
            setEditing(false); return;
          }
          if (menu && (event.key === 'Tab' || event.key === 'Enter') && shown.length === 1 && !shown[0].unavailable) {
            event.preventDefault(); toggle(shown[0].id); return;
          }
          if (!isComposerSend(event, sendShortcut)) return;
          event.preventDefault(); submit();
        }} />
      <div className="chat-composer-toolbar">
        <input type="file" multiple ref={picker} hidden aria-label="上传群文件" onChange={e => {
          upload(Array.from(e.currentTarget.files ?? [])); e.currentTarget.value = '';
        }} />
        <button className="room-icon" type="button" disabled={pending} aria-label="添加群文件" title="添加文件" onClick={() => picker.current?.click()}>
          <Paperclip size={16} />
        </button>
        <button className="room-icon" type="button" disabled={pending || !!quote} aria-label="选择提及的助理"
          title="选择提及的助理" onClick={() => setEditing(!editing)}><AtSign size={17} /></button>
        {(privateTarget || privateReply) && <button type="button" className="room-icon room-private-option" aria-pressed={privateReply}
          disabled={pending} title="你的提问仍在群里，助理只在私聊回复" onClick={() => drafts.edit(room, { privateReply: !privateReply })}>
          <LockKeyhole size={13} />私信回复
        </button>}
        <small>{pending ? '处理中…' : privateReply ? '提问公开，回复私信'
          : quote ? '定向回复' : picked.length || tag ? '指定助理回复' : '助理自主接话'}</small>
        <ChatComposerSend disabled={!canSend} shortcut={sendShortcut} onSend={submit} />
      </div>
    </div>
  </div>;
}
