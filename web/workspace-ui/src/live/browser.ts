import { useEffect, useRef, useState } from 'react';
import { command, request } from './api';

interface Tab { id: string; title: string; url: string; active?: boolean }
interface Session {
  id: string;
  epoch: number;
  url: string;
  title: string;
  tabs: Tab[];
  controlledByYou: boolean;
  ended?: boolean;
  workspace?: boolean;
  conversationId?: string;
}
interface Frame { data: string; width: number; height: number; tab?: string }
type Operation = { action: 'navigate' | 'new_tab'; url: string }
  | { action: 'select_tab' | 'close_tab'; tab: string }
  | { action: 'back' | 'forward' | 'reload' };

const root = '/api/browser';
const sessionPath = (id: string, action = '') => root + '/sessions/' + encodeURIComponent(id) + action;

export function useBrowserWorkbench(conversation?: string, ensureThread?: () => Promise<string>, report?: (message: string) => void) {
  const [client] = useState(() => crypto.randomUUID());
  const [enabled, setEnabled] = useState<boolean>();
  const [session, setSession] = useState<Session>();
  const [connected, setConnected] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  const frame = useRef<Frame>();
  const lastSession = useRef<Session>();
  const inFlight = useRef(false);
  const inputQueue = useRef(Promise.resolve());
  const id = session?.id;
  const epoch = session?.epoch;
  const controlled = session?.controlledByYou;
  const clientQuery = '?client=' + encodeURIComponent(client);

  const update = (value?: Session) => {
    lastSession.current = value;
    setSession(value);
  };

  useEffect(() => {
    if (!conversation) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ client, conversation });
    request<{ enabled: boolean; sessions: Session[] }>(root + '?' + query, { signal: controller.signal })
      .then(value => {
        if (controller.signal.aborted) return;
        setEnabled(value.enabled);
        const available = value.sessions.filter(item => !item.ended);
        const chosen = available.find(item => item.conversationId === conversation) ?? available.find(item => item.workspace);
        if (!inFlight.current) update(chosen);
      }).catch(error => { if (!controller.signal.aborted) report?.(error.message); });
    return () => controller.abort();
  }, [client, conversation, report]);

  useEffect(() => {
    if (!id) return;
    const events = new EventSource(sessionPath(id, '/stream') + clientQuery);
    const disconnected = () => {
      setConnected(false);
      frame.current = undefined;
      image.current?.removeAttribute('src');
    };
    events.addEventListener('frame', event => {
      const next: Frame = JSON.parse((event as MessageEvent).data);
      const current = lastSession.current;
      if (current?.tabs.some(tab => tab.active) && next.tab && !current.tabs.some(tab => tab.active && tab.id === next.tab)) return;
      frame.current = next;
      if (image.current) image.current.src = 'data:image/jpeg;base64,' + next.data;
      setConnected(true);
    });
    events.addEventListener('status', event => { if (!JSON.parse((event as MessageEvent).data).connected) disconnected(); });
    events.addEventListener('closed', () => { disconnected(); events.close(); });
    events.onerror = disconnected;
    return () => { events.close(); disconnected(); };
  }, [id, clientQuery]);

  useEffect(() => {
    if (!id || !controlled || epoch === undefined) return;
    const lease = { client, epoch };
    const renew = window.setInterval(() => {
      void command<Session>(sessionPath(id, '/renew'), lease).then(value => {
        if (lastSession.current?.id === id && lastSession.current.epoch === epoch) update(value);
      }).catch(() => {
        const current = lastSession.current;
        if (current?.id === id && current.epoch === epoch) update({ ...current, controlledByYou: false });
      });
    }, 5000);
    return () => {
      window.clearInterval(renew);
      void command(sessionPath(id, '/release'), lease).catch(() => {});
    };
  }, [id, controlled, epoch, client]);

  const start = async () => {
    const conversationId = conversation || await ensureThread?.();
    if (!conversationId) return;
    const value = await command<Session | { ego: { session?: Session; needsSetup: boolean } }>(
      root + '/open', { client, conversationId });
    if ('ego' in value) {
      if (!value.ego.session) throw new Error('请先在浏览器设置完成连接。');
      return value.ego.session;
    }
    return value;
  };
  const acquire = async (value: Session) => value.controlledByYou ? value
    : await command<Session>(sessionPath(value.id, '/takeover'), { client });
  const perform = async (operation: Operation) => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const current = lastSession.current ?? await start();
      if (!current) return;
      const value = await acquire(current);
      update(value);
      if (operation.action === 'new_tab' && !value.tabs.length) operation = { action: 'navigate', url: operation.url };
      update(await command<Session>(sessionPath(value.id, '/action'), { client, epoch: value.epoch, operation }));
    } catch (error) { report?.(error instanceof Error ? error.message : String(error)); }
    finally { inFlight.current = false; }
  };
  const toggleControl = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    try {
      const value = lastSession.current ?? await start();
      if (!value) return;
      update(value.controlledByYou && lastSession.current
        ? await command<Session>(sessionPath(value.id, '/release'), { client, epoch: value.epoch })
        : await acquire(value));
    } catch (error) { report?.(error instanceof Error ? error.message : String(error)); }
    finally { inFlight.current = false; }
  };
  const input = async (event: { type: 'click' | 'wheel'; x: number; y: number; deltaX?: number; deltaY?: number }
    | { type: 'text'; text: string } | { type: 'key'; key: string; code?: string; modifiers?: number }) => {
    const value = lastSession.current;
    if (!value?.controlledByYou) return;
    inputQueue.current = inputQueue.current.then(async () => {
      if (lastSession.current?.id !== value.id || lastSession.current.epoch !== value.epoch ||
          !lastSession.current.controlledByYou) return;
      const next = await command<Session>(sessionPath(value.id, '/input'), { client, epoch: value.epoch, event });
      if (lastSession.current?.id === value.id && lastSession.current.epoch === value.epoch &&
          lastSession.current.controlledByYou) update(next);
    }).catch(error => { report?.(error instanceof Error ? error.message : String(error)); });
    await inputQueue.current;
  };
  return { enabled, session, image, frame, connected, perform, toggleControl, input };
}
