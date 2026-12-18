import { useCallback, useEffect, useState } from 'react';
import { command, request, threadPath } from './api';

interface TerminalSession {
  id: string;
  number: number;
  label?: string;
  author: 'user' | 'agent';
  exited: boolean;
}
interface Listing {
  enabled: boolean;
  directory?: string;
  selectedId?: string;
  sessions: TerminalSession[];
}
interface TerminalOutput {
  reset: boolean;
  data: string;
  cursor: number;
  exited: boolean;
}
interface Job {
  id: string;
  command: string;
  exitCode?: number;
  output?: string;
  error?: string;
}
interface History {
  jobs: Job[];
  selected?: Job;
}

function terminalText(text: string) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\r\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

export function useTerminal(
  conversation?: string,
  history = false,
  jobId = '',
  ensureThread?: () => Promise<string>,
  report?: (message: string) => void,
) {
  const [listing, setListing] = useState<Listing>();
  const [jobHistory, setJobHistory] = useState<History>();
  const [output, setOutput] = useState<{ id: string; text: string; exited: boolean }>();
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState<string>();
  const refresh = useCallback(() => setAttempt(value => value + 1), []);
  const path = conversation ? threadPath(conversation, '/workbench/terminals') : '';
  const selected = listing?.sessions.find(item => item.id === (active ?? listing.selectedId)) ?? listing?.sessions[0];
  const sessionId = selected?.id;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    request<Listing>(path, { signal: controller.signal }).then(setListing)
      .catch(error => { if (!controller.signal.aborted) report?.(error.message); });
    return () => controller.abort();
  }, [path, attempt, report]);

  useEffect(() => {
    if (!conversation || !history) return;
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (jobId) query.set('jobId', jobId);
    request<History>(threadPath(conversation, '/workbench/jobs') + '?' + query, { signal: controller.signal })
      .then(setJobHistory)
      .catch(error => { if (!controller.signal.aborted) report?.(error.message); });
    return () => controller.abort();
  }, [conversation, history, jobId, report]);

  useEffect(() => {
    if (!path || !sessionId || history) return;
    const controller = new AbortController();
    const { signal } = controller;
    let cursor: number | undefined;
    const follow = async () => {
      try {
        while (!signal.aborted) {
          const query = cursor === undefined ? '' : '?after=' + cursor;
          const frame = await request<TerminalOutput>(path + '/' + sessionId + '/output' + query, { signal });
          if (signal.aborted) return;
          cursor = frame.cursor;
          if (frame.data || frame.reset || frame.exited) {
            setOutput(previous => ({
              id: sessionId, exited: frame.exited,
              text: ((frame.reset || previous?.id !== sessionId ? '' : previous.text) + terminalText(frame.data)).slice(-120_000),
            }));
          }
          if (frame.exited) break;
        }
      } catch (error) {
        if (!signal.aborted) report?.(error instanceof Error ? error.message : String(error));
      }
    };
    void follow();
    return () => controller.abort();
  }, [path, sessionId, history, report, attempt]);

  const open = async (ifEmpty = false) => {
    const id = conversation || await ensureThread?.();
    if (!id) return;
    const base = threadPath(id, '/workbench/terminals');
    const result = await command<TerminalSession>(base, { requestId: crypto.randomUUID(), ifEmpty });
    setActive(result.id);
    refresh();
    return { base, session: result };
  };

  return {
    listing, sessionId, output: output?.id === sessionId ? output : undefined, jobHistory, open,
    select: async (id: string) => {
      await command(path + '/' + id, { action: 'select' });
      setActive(id);
    },
    close: async () => {
      if (!sessionId) return;
      await command(path + '/' + sessionId, { action: 'close' });
      setActive(undefined);
      refresh();
    },
    run: async (input: string) => {
      const current = sessionId ? { base: path, session: selected } : await open(true);
      if (current?.session?.author === 'user') {
        await command(current.base + '/' + current.session.id,
          { action: 'input', data: input + '\r', requestId: crypto.randomUUID() });
      }
    },
    interrupt: async () => {
      if (sessionId && selected?.author === 'user') await command(path + '/' + sessionId, { action: 'interrupt' });
    },
  };
}
