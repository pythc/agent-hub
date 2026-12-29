import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import '@xterm/xterm/css/xterm.css';
import { command, request, WorkspaceRequestError } from '../../live/api';

export type Session = {
  id: string;
  author: 'user' | 'agent';
  number: number;
  label?: string;
  shell: string;
  exited: boolean;
  exitCode?: number;
};
export type State = 'connecting' | 'online' | 'retry' | 'exited' | 'offline';
interface Frame {
  data: string;
  reset: boolean;
  cursor: number;
  cols: number;
  rows: number;
  exited: boolean;
}
type Events = {
  state: (state: State) => void;
  error: (message: string) => void;
  selection: (selected: boolean) => void;
  search: () => void;
  results: (value: string) => void;
  bottom: (atEnd: boolean) => void;
};
const decorations = {
  matchBackground: '#b38834',
  activeMatchBackground: '#d97706',
  activeMatchColorOverviewRuler: '#d97706',
  matchOverviewRuler: '#ca8a04',
};
function palette() {
  const dark = document.documentElement.dataset.settingsTheme === 'dark';
  const background = getComputedStyle(document.documentElement).getPropertyValue('--bg-canvas').trim();
  return {
    background,
    foreground: dark ? '#e7e7ec' : '#242429',
    cursor: dark ? '#e4e4e7' : '#27272a',
    selectionBackground: dark ? '#465976' : '#cfe6fc',
    ...(!dark && {
      red: '#ad222a',
      green: '#18713c',
      blue: '#2057b5',
      yellow: '#946818',
      magenta: '#913991',
      cyan: '#087684',
      white: '#585863',
      brightWhite: '#45454e',
    }),
  };
}

// Keep one ordered writer per PTY, including while changing docks. An uncertain
// delivery stops queued input. Never replay a command on reconnection.
const writers = new Map<string, { text: string; pending: boolean; report: Events['error'] }>();
function input(path: string, data: string, report: Events['error']) {
  const queue = writers.get(path) ?? { text: '', pending: false, report };
  queue.report = report;
  writers.set(path, queue);
  queue.text += data;
  if (queue.pending) return;
  queue.pending = true;
  window.setTimeout(async () => {
    try {
      while (queue.text) {
        let length = Math.min(32768, queue.text.length);
        if (length < queue.text.length && /[\ud800-\udbff]/.test(queue.text[length - 1])) length--;
        const chunk = queue.text.slice(0, length);
        queue.text = queue.text.slice(length);
        await command(path, { action: 'input', data: chunk, requestId: crypto.randomUUID() });
      }
    } catch (e) {
      queue.report((e as Error).message);
    } finally {
      writers.delete(path);
    }
  }, 8);
}

export function attachPty(host: HTMLDivElement, path: string, session: Session, events: Events) {
  const writable = session.author === 'user' && !session.exited;
  const term = new Terminal({
    theme: palette(),
    fontSize: 13,
    lineHeight: 1.22,
    scrollback: 5000,
    cursorBlink: writable,
    disableStdin: true,
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    minimumContrastRatio: 3.5,
    allowProposedApi: true,
    logLevel: 'off',
    overviewRuler: { width: 6 },
  });
  const fit = new FitAddon();
  const search = new SearchAddon({ highlightLimit: 2000 });
  term.loadAddon(fit);
  term.loadAddon(search);
  term.open(host);
  let disposed = false,
    ready = false,
    ended = false,
    resizing = false,
    retry = 0,
    resize = 0;
  let cursor: number | undefined, controller: AbortController | undefined;
  let serverCols = 0,
    serverRows = 0;
  const theme = new MutationObserver(() => {
    term.options.theme = palette();
  });
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-settings-theme'] });
  const size = async () => {
    if (disposed || !ready || resizing || !host.clientWidth || !host.clientHeight) return;
    const proposed = fit.proposeDimensions();
    if (!proposed) return;
    const cols = Math.min(500, Math.max(2, proposed.cols)),
      rows = Math.min(200, Math.max(1, proposed.rows));
    if (term.cols !== cols || term.rows !== rows) term.resize(cols, rows);
    if (!writable || ended || (cols === serverCols && rows === serverRows)) return;
    resizing = true;
    try {
      await command(path, { action: 'resize', cols, rows });
      serverCols = cols;
      serverRows = rows;
    } catch (e) {
      if (!disposed && !ended) events.error((e as Error).message);
    } finally {
      resizing = false;
    }
    if (!disposed && (term.cols !== cols || term.rows !== rows)) void size();
  };
  const observer = new ResizeObserver(() => {
    clearTimeout(resize);
    resize = window.setTimeout(size, 60);
  });
  observer.observe(host);
  term.onData((data) => {
    if (writable && ready && !ended) input(path, data, events.error);
  });
  term.onSelectionChange(() => events.selection(term.hasSelection()));
  term.onScroll(() => events.bottom(term.buffer.active.viewportY >= term.buffer.active.baseY));
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if ((e.code === 'Backquote' && e.ctrlKey) || (e.metaKey && ['KeyJ', 'KeyE', 'KeyP'].includes(e.code))) return false;
    if (e.metaKey || (e.ctrlKey && e.shiftKey)) {
      if (e.code === 'KeyF') {
        e.preventDefault();
        events.search();
        return false;
      }
      if (e.code === 'KeyK') {
        e.preventDefault();
        term.clear();
        return false;
      }
      if (e.code === 'KeyC' && term.hasSelection()) {
        e.preventDefault();
        void navigator.clipboard.writeText(term.getSelection()).catch((e) => events.error(e.message));
        return false;
      }
    }
    return true;
  });
  search.onDidChangeResults(({ resultCount, resultIndex }) =>
    events.results(resultCount > 2000 ? '2000+' : resultIndex + 1 + '/' + resultCount),
  );
  const poll = async () => {
    if (disposed || ended || document.hidden) return;
    const { signal } = (controller = new AbortController());
    try {
      while (!signal.aborted) {
        const frame: Frame = await request(
          path + '/output' + (cursor == null ? '' : '?after=' + cursor + (ready ? '' : '&resume=1')),
          { signal },
        );
        if (signal.aborted) return;
        if (frame.reset) {
          ready = false;
          term.reset();
          term.resize(frame.cols, frame.rows);
          serverCols = frame.cols;
          serverRows = frame.rows;
        }
        // Enqueue a received frame once, even if visibility changes during a write.
        cursor = frame.cursor;
        if (frame.data) await new Promise<void>((resolve) => term.write(frame.data, resolve));
        if (signal.aborted) return;
        ended = frame.exited;
        ready = true;
        term.options.disableStdin = ended || !writable;
        events.state(ended ? 'exited' : 'online');
        void size();
        if (ended) return;
      }
    } catch (e) {
      if (signal.aborted) return;
      ready = false;
      term.options.disableStdin = true;
      if (e instanceof WorkspaceRequestError && [401, 403, 404].includes(e.status)) {
        events.state('offline');
        events.error(e.message);
        return;
      }
      events.state('retry');
      retry = window.setTimeout(poll, 1500);
    }
  };
  const visibility = () => {
    clearTimeout(retry);
    controller?.abort();
    ready = false;
    term.options.disableStdin = true;
    if (!document.hidden) void poll();
  };
  document.addEventListener('visibilitychange', visibility);
  void poll();
  term.focus();
  return {
    term,
    find(text: string, previous = false, incremental = false) {
      if (!text) {
        search.clearDecorations();
        term.clearSelection();
        events.results('');
        return;
      }
      const opts = { decorations, incremental };
      if (!(previous ? search.findPrevious(text, opts) : search.findNext(text, opts))) events.results('0/0');
    },
    dispose() {
      disposed = true;
      controller?.abort();
      document.removeEventListener('visibilitychange', visibility);
      clearTimeout(retry);
      clearTimeout(resize);
      observer.disconnect();
      theme.disconnect();
      term.dispose();
    },
  };
}
