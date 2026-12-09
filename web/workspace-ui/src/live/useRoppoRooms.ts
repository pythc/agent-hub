import { useCallback, useEffect, useRef, useState } from 'react';
import { chat, command, request } from './api';
import type { Conversation, RoppoRoom, RoppoRoomView } from './contracts';

const route = chat + '/roppos';
const roomFromHash = () => location.hash.match(/^#roppo-room\/([0-9a-f-]{36})$/i)?.[1] ?? '';
type Directory = { rooms: RoppoRoom[]; assistants: Conversation[] };

function mergeMessages(previous: RoppoRoomView, next: RoppoRoomView) {
  const byId = new Map([...previous.messages, ...next.messages].map(message => [message.id, message]));
  return Array.from(byId.values()).sort((a, b) => a.sequence - b.sequence);
}

export function useRoppoRooms(enabled: boolean, upsert: (row: Conversation) => void, report: (error: unknown) => void) {
  const [roomId, setRoomId] = useState(roomFromHash);
  const [rooms, setRooms] = useState<RoppoRoom[]>([]);
  const [view, setView] = useState<RoppoRoomView>();
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  const selected = useRef(roomId);
  const expanded = useRef(false);
  const pendingMessage = useRef<{ roomId: string; text: string; clientMessageId: string }>();

  const activate = useCallback((id: string) => {
    if (selected.current === id) return;
    selected.current = id;
    setRoomId(id);
    setView(undefined);
    expanded.current = false;
    setLoadingEarlier(false);
    setError('');
  }, []);
  const open = useCallback((id: string) => {
    activate(id);
    history.replaceState(null, '', '/chat#roppo-room/' + id);
  }, [activate]);
  const close = useCallback((conversationId?: string) => {
    if (!selected.current) return;
    activate('');
    history.replaceState(null, '', conversationId ? '/chat#conversation/' + conversationId : '/chat');
  }, [activate]);

  useEffect(() => {
    const follow = () => activate(roomFromHash());
    window.addEventListener('hashchange', follow);
    return () => window.removeEventListener('hashchange', follow);
  }, [activate]);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const stream = new EventSource(route + '/events');
    let directoryTask: number | undefined;
    let roomTask: number | undefined;
    let reading = false;
    let pending = false;
    const readDirectory = async () => {
      if (reading) { pending = true; return; }
      reading = true;
      try {
        const data = await request<Directory>(route, { signal: controller.signal });
        if (controller.signal.aborted) return;
        setRooms(data.rooms);
        data.assistants.forEach(upsert);
      } catch (error) {
        if (!controller.signal.aborted) report(error);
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
    stream.addEventListener('open', reconnect);
    stream.addEventListener('change', event => {
      const notice = JSON.parse((event as MessageEvent).data) as { type: string; roomId?: string };
      if (notice.type === 'directory') reconnect();
      else if (notice.roomId === selected.current) scheduleRoom();
    });
    void readDirectory();
    return () => {
      stream.close();
      controller.abort();
      window.clearTimeout(directoryTask);
      window.clearTimeout(roomTask);
    };
  }, [enabled, report, upsert]);

  useEffect(() => {
    if (!enabled || !roomId) return;
    const controller = new AbortController();
    request<RoppoRoomView>(route + '/' + roomId, { signal: controller.signal }).then(next => {
      if (controller.signal.aborted) return;
      setView(previous => expanded.current && previous?.room.id === next.room.id
        ? { ...next, before: previous.before, messages: mergeMessages(previous, next) } : next);
      setError('');
    }).catch(error => {
      if (!controller.signal.aborted) setError(error instanceof Error ? error.message : '无法读取会话。');
    });
    return () => controller.abort();
  }, [enabled, revision, roomId]);

  const before = view?.before;
  const loadEarlier = async () => {
    if (!roomId || !before || loadingEarlier) return;
    setLoadingEarlier(true);
    try {
      const next = await request<RoppoRoomView>(route + '/' + roomId + '?before=' + before);
      if (selected.current !== roomId) return;
      expanded.current = true;
      setView(previous => previous?.room.id === roomId
        ? { ...previous, before: next.before, messages: mergeMessages(next, previous) } : next);
    } catch (error) {
      report(error);
    } finally {
      if (selected.current === roomId) setLoadingEarlier(false);
    }
  };

  const send = async (text: string) => {
    if (pendingMessage.current?.roomId !== roomId || pendingMessage.current.text !== text)
      pendingMessage.current = { roomId, text, clientMessageId: crypto.randomUUID() };
    const sent = pendingMessage.current;
    await command(route + '/' + roomId, { text, clientMessageId: sent.clientMessageId });
    if (pendingMessage.current === sent) pendingMessage.current = undefined;
    refresh(v => v + 1);
  };

  const latest = view?.room.id === roomId ? view : undefined;
  return {
    rooms, roomId: enabled ? roomId : '', open, close, send, loadEarlier, loadingEarlier, error,
    current: latest,
  };
}
