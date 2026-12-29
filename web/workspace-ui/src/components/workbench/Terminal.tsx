import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bot,
  ChevronDown,
  Eraser,
  History,
  PanelBottom,
  PanelRight,
  Plus,
  Quote,
  Search,
  Square,
  SquareTerminal,
  Trash2,
  X,
} from 'lucide-react';
import { command, request, threadPath } from '../../live/api';
import { Action, quote, useLabels } from './controls';
import type { Dock, Insert } from './Panels';
import { Jobs } from './Jobs';
import { attachPty, type Session, type State } from './pty';

interface Listing {
  enabled: boolean;
  sessions: Session[];
  selectedId?: string;
}
type Last = { last?: { text: string; exitCode: number; truncated: boolean } };
const nameOf = (s: Session) => s.label || s.shell + ' ' + s.number;

function Screen({
  path,
  session,
  insert,
  changed,
  report,
  close,
}: {
  path: string;
  session: Session;
  insert: Insert;
  changed: () => void;
  report: (message: string) => void;
  close: () => void;
}) {
  const t = useLabels();
  const host = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof attachPty>>();
  const [state, setState] = useState<State>('connecting');
  const [selected, setSelected] = useState(false);
  const [bottom, setBottom] = useState(true);
  const [searching, search] = useState(false);
  const [results, setResults] = useState('');
  const [value, setValue] = useState('');
  const agent = session.author === 'agent';
  useEffect(() => {
    const pty = attachPty(host.current!, path, session, {
      state: (next) => {
        setState(next);
        if (next === 'exited' && !session.exited) changed();
      },
      selection: setSelected,
      error: report,
      search: () => search(true),
      results: setResults,
      bottom: setBottom,
    });
    controller.current = pty;
    return () => {
      controller.current = undefined;
      pty.dispose();
    };
  }, [path, changed, report]);
  const quoteOutput = async () => {
    const selectedText = controller.current?.term.getSelection();
    const title = nameOf(session);
    if (selectedText) {
      insert(
        quote(title + (selectedText.length > 8192 ? t(' · 节选', ' · excerpt') : ''), selectedText.slice(0, 8192)),
      );
      return;
    }
    const { last } = await request<Last>(path + '/last');
    if (!controller.current) return;
    if (!last?.text)
      return report(
        t('未检测到上一条输出，请先在终端中选中要引用的内容。', 'Select text in the terminal to quote it.'),
      );
    insert(quote(title + ' · exit ' + last.exitCode + (last.truncated ? t(' · 末尾节选', ' · tail') : ''), last.text));
  };
  const stopSearch = () => {
    search(false);
    setValue('');
    controller.current?.find('');
    controller.current?.term.focus();
  };
  const status = {
    connecting: t('连接中…', 'Connecting…'),
    online: agent ? t('Agent · 只读', 'Agent · Read-only') : t('已连接', 'Connected'),
    retry: t('连接中断，正在重连…', 'Reconnecting…'),
    offline: t('已断开', 'Disconnected'),
    exited: t('已退出', 'Exited') + ' ' + (session.exitCode ?? ''),
  }[state];
  return (
    <>
      {searching && (
        <div className="wb-bar wb-find">
          <Search size={14} />
          <input
            autoFocus
            aria-label={t('查找终端输出', 'Find in terminal')}
            placeholder={t('查找', 'Find')}
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              controller.current?.find(e.target.value, false, true);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') controller.current?.find(value, e.shiftKey);
              if (e.key === 'Escape') {
                e.preventDefault();
                stopSearch();
              }
            }}
          />
          <span aria-live="polite">{results}</span>
          <Action label={t('上一个', 'Previous')} onClick={() => controller.current?.find(value, true)}>
            <ArrowUp />
          </Action>
          <Action label={t('下一个', 'Next')} onClick={() => controller.current?.find(value)}>
            <ArrowDown />
          </Action>
          <Action label={t('关闭查找', 'Close search')} onClick={stopSearch}>
            <X />
          </Action>
        </div>
      )}
      <div className="wb-screen">
        <div className="wb-pty" ref={host} />
        {!bottom && (
          <Action
            className="wb-icon wb-jump"
            label={t('滚动到底部', 'Scroll to bottom')}
            onClick={() => controller.current?.term.scrollToBottom()}
          >
            <ChevronDown />
          </Action>
        )}
      </div>
      <div className="wb-bar wb-status">
        <span className="wb-dot" data-state={state} />
        <span role="status" title={status} className="wb-grow">
          {status}
        </span>
        <Action
          label={t('查找终端输出', 'Find in terminal')}
          aria-pressed={searching}
          onClick={() => (searching ? stopSearch() : search(true))}
        >
          <Search />
        </Action>
        <Action
          label={selected ? t('引用选区', 'Quote selection') : t('引用上一条输出', 'Quote last output')}
          onClick={() => void quoteOutput().catch((e) => report(e.message))}
        >
          <Quote />
        </Action>
        <Action
          label={t('清屏', 'Clear screen')}
          onClick={() => {
            controller.current?.term.clear();
            controller.current?.term.focus();
          }}
        >
          <Eraser />
        </Action>
        {!agent && state !== 'exited' && (
          <Action
            label={t('中断命令 (Ctrl+C)', 'Interrupt (Ctrl+C)')}
            disabled={state !== 'online'}
            onClick={() => {
              controller.current?.term.input('\x03');
              controller.current?.term.focus();
            }}
          >
            <Square />
          </Action>
        )}
        <Action label={t('结束终端', 'End terminal')} onClick={close}>
          <Trash2 />
        </Action>
      </div>
    </>
  );
}

export default function Terminal({ thread, insert, onMove, onDismiss }: Dock & { thread: string; insert: Insert }) {
  const t = useLabels();
  const base = threadPath(thread, '/workbench/terminals');
  const [listing, setListing] = useState<Listing>();
  const [chosen, choose] = useState<string>();
  const [closing, setClosing] = useState<string>();
  const [history, setHistory] = useState(false);
  const [error, report] = useState('');
  const [pending, setPending] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const reload = useCallback(() => setRefresh((n) => n + 1), []);
  const active =
    listing?.sessions.find((s) => s.id === chosen) ??
    listing?.sessions.find((s) => s.id === listing.selectedId) ??
    listing?.sessions[0];
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let timer = 0;
    const load = async () => {
      try {
        if (!document.hidden) {
          const value = await request<Listing>(base, { signal });
          if (!signal.aborted) setListing(value);
        }
      } catch (e) {
        if (!signal.aborted) report((e as Error).message);
      }
      if (!signal.aborted) timer = window.setTimeout(load, 4000);
    };
    void load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [base, refresh]);
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [active?.id, history]);
  const perform = async (op: 'open' | 'close' | 'select', id?: string) => {
    if (pending) return;
    if (
      op === 'close' &&
      active &&
      !active.exited &&
      !window.confirm(
        t('结束此终端及其运行中的进程？', 'End this terminal and its running processes?') + '\n' + nameOf(active),
      )
    )
      return;
    report('');
    setPending(true);
    if (op === 'close') setClosing(id);
    try {
      if (op === 'open') choose((await command<Session>(base, { requestId: crypto.randomUUID() })).id);
      else {
        await command(base + '/' + id, { action: op });
        if (op === 'close') setListing((old) => old && { ...old, sessions: old.sessions.filter((s) => s.id !== id) });
        choose(op === 'select' ? id : undefined);
      }
      reload();
    } catch (e) {
      report((e as Error).message);
    } finally {
      setPending(false);
      setClosing(undefined);
    }
  };
  if (history) return <Jobs thread={thread} insert={insert} back={() => setHistory(false)} />;
  return (
    <>
      <div className="wb-bar">
        <div className="wb-tabs" aria-label={t('终端会话', 'Terminal sessions')}>
          {!active && (
            <strong>
              <SquareTerminal size={15} />
              {t('终端', 'Terminal')}
            </strong>
          )}
          {listing?.sessions.map((s) => (
            <button
              title={nameOf(s)}
              key={s.id}
              ref={active?.id === s.id ? ref : undefined}
              aria-pressed={active?.id === s.id}
              onClick={() => void perform('select', s.id)}
            >
              {s.author === 'agent' ? <Bot size={15} /> : <SquareTerminal size={14} />}
              <span>{nameOf(s)}</span>
              {s.exited && <small>({s.exitCode})</small>}
            </button>
          ))}
        </div>
        <Action
          label={t('新建终端', 'New terminal')}
          disabled={pending || !listing?.enabled}
          onClick={() => void perform('open')}
        >
          <Plus />
        </Action>
        <Action label={t('Agent 命令历史', 'Agent commands')} onClick={() => setHistory(true)}>
          <History />
        </Action>
        {onMove && (
          <Action label={onDismiss ? t('移到右侧', 'Move to right') : t('移到底部', 'Move to bottom')} onClick={onMove}>
            {onDismiss ? <PanelRight /> : <PanelBottom />}
          </Action>
        )}
        {onDismiss && (
          <Action label={t('收起终端', 'Hide terminal')} onClick={onDismiss}>
            <X />
          </Action>
        )}
      </div>
      {error && (
        <div className="wb-alert" role="alert">
          <span>{error}</span>
          <Action label={t('关闭', 'Dismiss')} onClick={() => report('')}>
            <X />
          </Action>
        </div>
      )}
      {closing ? (
        <div className="wb-empty">…</div>
      ) : active ? (
        <Screen
          key={active.id}
          session={active}
          path={base + '/' + active.id}
          insert={insert}
          changed={reload}
          report={report}
          close={() => void perform('close', active.id)}
        />
      ) : (
        <div className="wb-empty">
          <SquareTerminal size={26} strokeWidth={1.5} />
          {!listing ? (
            '…'
          ) : listing.enabled ? (
            <button className="wb-primary" disabled={pending} onClick={() => void perform('open')}>
              {t('打开终端', 'Open terminal')}
            </button>
          ) : (
            t('当前工作区未启用交互式终端', 'Interactive terminals are disabled here')
          )}
          <button onClick={() => setHistory(true)}>{t('查看 Agent 命令历史', 'View Agent commands')}</button>
        </div>
      )}
    </>
  );
}
