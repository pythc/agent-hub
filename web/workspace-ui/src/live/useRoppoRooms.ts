import { useCallback, useEffect, useRef, useState } from 'react';
import { chat, command, request, visibleEvents, WorkspaceRequestError } from './api';
import type { Conversation, RoomPost, RoppoRoom, RoppoRoomView } from './contracts';
import { RoomDrafts } from './room-drafts';

const route = chat + '/roppos';
const roomFromHash = () => location.hash.match(/^#roppo-room\/([0-9a-f-]{36})$/i)?.[1] ?? '';
type Directory = { rooms: RoppoRoom[]; assistants: Conversation[]; conversationIds: string[] };
type Notice = { type: 'directory' } | { type: 'room'; roomId: string; previewChanged?: boolean }
  | { type: 'deleted'; roomId: string };

function mergeMessages(previous: RoppoRoomView, next: RoppoRoomView) {
  const byId = new Map([...previous.messages, ...next.messages].map(message => [message.id, message]));
  return Array.from(byId.values()).sort((a, b) => a.sequence - b.sequence);
}

export function useRoppoRooms(enabled: boolean, beginDirectorySync: () => (data: Directory) => void, report: (error: unknown) => void) {
  const [roomId, setRoomId] = useState(roomFromHash);
  const [rooms, setRooms] = useState<RoppoRoom[]>([]);
  const [view, setView] = useState<RoppoRoomView>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const selected = useRef(roomId);
  const mutationVersion = useRef(0);
  const expanded = useRef(false);
  const [drafts] = useState(() => new RoomDrafts());
  const retries = useRef(new Map<string, { fingerprint: string; clientMessageId: string }>());
  // A form owns its answers. Reuse its key on a retry without retaining
  // sensitive fields after the form changes or leaves the screen.
  const formKeys = useRef(new WeakMap<string[], string>());
  const clearDrafts = useCallback(() => {
    retries.current.clear();
    formKeys.current = new WeakMap();
    drafts.retain(new Set());
  }, [drafts]);

  const activate = useCallback((id: string) => {
    if (selected.current === id) return;
    selected.current = id;
    setRoomId(id);
    setView(undefined);
    expanded.current = false;
    setLoadingEarlier(false);
    setError('');
  }, []);
  const open = useCallback((id: string, inline = false) => {
    activate(id);
    if (!inline) history.replaceState(null, '', '/chat#roppo-room/' + id);
  }, [activate]);
  const close = useCallback((conversationId?: string) => {
    if (!selected.current) return;
    activate('');
    history.replaceState(null, '', conversationId ? '/chat#conversation/' + conversationId : '/chat');
  }, [activate]);
  const forgetRoom = useCallback((id: string) => {
    mutationVersion.current++;
    setRooms(previous => previous.filter(room => room.id !== id));
    retries.current.delete(id);
    drafts.forget(id);
    if (selected.current === id) close();
    else if (selected.current) refresh(v => v + 1);
  }, [close, drafts]);

  useEffect(() => {
    const follow = () => activate(roomFromHash());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [activate]);

  useEffect(() => {
    if (!enabled) {
      clearDrafts();
      setView(undefined);
      setRooms([]);
      return;
    }
    const controller = new AbortController();
    let directoryTask: number | undefined;
    let roomTask: number | undefined;
    let reading = false;
    let pending = false;
    const readDirectory = async () => {
      if (reading) { pending = true; return; }
      reading = true;
      const version = mutationVersion.current;
      // An older directory response cannot revoke rooms created mid-read.
      const observed = new Set([selected.current, ...drafts.ids(), ...retries.current.keys()]);
      const sync = beginDirectorySync();
      try {
        const data = await request<Directory>(route, { signal: controller.signal });
        if (controller.signal.aborted) return;
        if (version !== mutationVersion.current) { pending = true; return; }
        const valid = new Set(data.rooms.filter(room => room.kind === 'group').map(room => room.id));
        for (const id of observed) if (!valid.has(id)) retries.current.delete(id);
        drafts.retain(valid, observed);
        if (selected.current && observed.has(selected.current) && !data.rooms.some(room => room.id === selected.current)) close();
        setRooms(data.rooms);
        sync(data);
      } catch (error) {
        if (controller.signal.aborted) return;
        if (error instanceof WorkspaceRequestError && [401, 403].includes(error.status)) {
          clearDrafts();
          setRooms([]);
          close();
        }
        report(error);
      } finally {
        reading = false;
        if (pending && !controller.signal.aborted) { pending = false; scheduleDirectory(); }
      }
    };
    const scheduleDirectory = () => {
      if (directoryTask !== undefined) return;
      directoryTask = window.setTimeout(() => { directoryTask = undefined; void readDirectory(); }, 100);
    };
    const scheduleRoom = () => {
      if (roomTask !== undefined || !selected.current) return;
      roomTask = window.setTimeout(() => { roomTask = undefined; refresh(v => v + 1); }, 100);
    };
    const reconnect = () => { scheduleDirectory(); scheduleRoom(); };
    // Subscribe before reading the initial directory so a change cannot fall in the gap.
    let opened = false;
    const fallback = window.setTimeout(() => { void readDirectory(); }, 250);
    const unsubscribe = visibleEvents(route + '/events', stream => {
      stream.addEventListener('open', () => {
        window.clearTimeout(fallback);
        if (opened) reconnect();
        else { opened = true; void readDirectory(); }
      });
      stream.addEventListener('change', event => {
        const notice = JSON.parse((event as MessageEvent).data) as Notice;
        if (notice.type === 'directory') reconnect();
        else if (notice.type === 'deleted') forgetRoom(notice.roomId);
        else {
          if (notice.previewChanged) scheduleDirectory();
          if (notice.roomId === selected.current) scheduleRoom();
        }
      });
    });
    return () => {
      window.clearTimeout(fallback);
      unsubscribe();
      controller.abort();
      window.clearTimeout(directoryTask);
      window.clearTimeout(roomTask);
    };
  }, [enabled, report, beginDirectorySync, forgetRoom, drafts, clearDrafts, close]);

  useEffect(() => {
    if (!enabled || !roomId) return;
    const controller = new AbortController();
    const version = mutationVersion.current;
    request<RoppoRoomView>(route + '/' + roomId, { signal: controller.signal }).then(next => {
      if (controller.signal.aborted || version !== mutationVersion.current) return;
      setView(previous => expanded.current && previous?.room.id === next.room.id
        ? { ...next, before: previous.before, messages: mergeMessages(previous, next) } : next);
      setError('');
    }).catch(error => {
      if (controller.signal.aborted || version !== mutationVersion.current) return;
      // A background tab may have missed the deletion event while the stream was closed.
      if (error instanceof WorkspaceRequestError && [401, 403, 404].includes(error.status)) {
        forgetRoom(roomId);
        return;
      }
      setError(error instanceof Error ? error.message : '无法读取会话。');
    });
    return () => controller.abort();
  }, [enabled, revision, roomId, forgetRoom]);

  const before = view?.before;
  const loadEarlier = async () => {
    if (!roomId || !before || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const next = await request<RoppoRoomView>(route + '/' + roomId + '?before=' + before);
      if (selected.current !== roomId) return;
      if (next.room.id !== roomId) return;
      expanded.current = true;
      setView(previous => previous?.room.id === roomId
        ? { ...previous, before: next.before, messages: mergeMessages(next, previous) } : next);
    } catch (error) {
      if (error instanceof WorkspaceRequestError && [401, 403, 404].includes(error.status)) forgetRoom(roomId);
      else report(error);
    } finally {
      if (selected.current === roomId) setLoadingEarlier(false);
    }
  };

  const send = async (input: RoomPost) => {
    if (!enabled || selected.current !== roomId || view?.room.id !== roomId || view.room.kind !== 'group')
      throw new Error('群聊已切换，请重新确认消息。');
    // Preserve the original clientMessageId on an uncertain retry, even if
    // the user sent a different draft in another room in the meantime.
    let clientMessageId: string;
    if (input.answers) {
      clientMessageId = formKeys.current.get(input.answers) ?? crypto.randomUUID();
      formKeys.current.set(input.answers, clientMessageId);
    } else {
      const fingerprint = JSON.stringify(input);
      const previous = retries.current.get(roomId);
      clientMessageId = previous?.fingerprint === fingerprint ? previous.clientMessageId : crypto.randomUUID();
      retries.current.set(roomId, { fingerprint, clientMessageId });
    }
    try {
      await command(route + '/' + roomId, { ...input, clientMessageId });
      if (retries.current.get(roomId)?.clientMessageId === clientMessageId) retries.current.delete(roomId);
    } catch (error) {
      if (error instanceof WorkspaceRequestError && error.code === 'roppo_room_missing') forgetRoom(roomId);
      else if (selected.current === roomId) {
        if (error instanceof WorkspaceRequestError && error.code === 'roppo_message_missing') expanded.current = false;
        refresh(v => v + 1);
      }
      throw error;
    }
    refresh(v => v + 1);
  };

  const rename = async (id: string, name: string) => {
    const room = await command<RoppoRoom>(route + '/' + id, { name }, 'PATCH');
    mutationVersion.current++;
    setRooms(previous => previous.map(item => item.id === room.id ? { ...item, title: room.title } : item));
    setView(previous => previous?.room.id === room.id ? { ...previous, room: { ...previous.room, title: room.title } } : previous);
    refresh(v => v + 1);
  };

  const remove = async (id: string) => {
    await request(route + '/' + id, { method: 'DELETE' });
    forgetRoom(id);
  };

  const latest = view?.room.id === roomId ? view : undefined;
  return {
    rooms, roomId: enabled ? roomId : '', open, close, send, rename, remove, loadEarlier, loadingEarlier, error,
    current: enabled ? latest : undefined, drafts, clearDrafts,
  };
}
