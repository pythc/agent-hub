import { useCallback, useEffect, useState } from 'react';
import type { FileDiffSummary, WorkspaceFileEntry } from '../data/harness';
import { chat, request, threadPath } from './api';
import type { Snapshot } from './contracts';

type FileIndex = { files: { path: string }[] };
type FileReading = { text?: string; truncated?: boolean; binary?: boolean };
const noFiles: FileIndex['files'] = [];
const noDiffs: FileDiffSummary[] = [];

export function useFileIndex(conversation: string | undefined, enabled: boolean) {
  const [index, setIndex] = useState<{ conversation: string; files: FileIndex['files'] }>();
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (!conversation || !enabled) return;
    const controller = new AbortController();
    setProblem('');
    request<FileIndex>(threadPath(conversation, '/workbench/files'), { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setIndex({ conversation, files: value.files }); })
      .catch(error => { if (!controller.signal.aborted) setProblem(error.message); });
    return () => controller.abort();
  }, [conversation, enabled]);
  return { files: index?.conversation === conversation ? index?.files ?? noFiles : noFiles, problem,
    loading: enabled && !!conversation && index?.conversation !== conversation && !problem };
}

export function useWorkspaceFile(conversation?: string, path?: string | null) {
  const [reading, setReading] = useState<{ key: string; value: WorkspaceFileEntry }>();
  const key = conversation + ':' + path;
  useEffect(() => {
    if (!conversation || !path) return;
    const controller = new AbortController();
    const description = { path, language: path.includes('.') ? path.split('.').at(-1)?.toUpperCase() ?? '' : '', size: '' };
    const commit = (lines: string[]) => {
      if (!controller.signal.aborted) setReading({ key, value: { ...description, lines } });
    };
    request<FileReading>(threadPath(conversation, '/workbench/file') + '?' + new URLSearchParams({ path }),
      { signal: controller.signal }).then(value => {
        const lines = value.binary ? ['二进制文件'] : (value.text ?? '').split('\n');
        if (value.truncated) lines.push('…');
        commit(lines);
      }).catch(error => commit([error.message]));
    return () => controller.abort();
  }, [conversation, path, key]);
  return reading?.key === key ? reading.value : undefined;
}

/** Launcher thumbnails only. The reviewer reads the entire paginated patch history. */
export function snapshotDiffs(snapshot?: Snapshot) {
  const byPath = new Map<string, FileDiffSummary>();
  for (const message of snapshot?.messages ?? []) {
    for (const patch of message.fileChanges ?? []) {
      const lines = patch.hunks.flatMap(hunk => {
        let oldLine = hunk.oldStart;
        let newLine = hunk.newStart;
        return hunk.lines.flatMap((line): FileDiffSummary['lines'] => {
          const code = line.slice(1);
          if (line.startsWith('+')) return [{ kind: 'add', num: newLine++, code }];
          if (line.startsWith('-')) return [{ kind: 'del', num: oldLine++, code }];
          if (line.startsWith(' ')) {
            oldLine++;
            return [{ kind: 'ctx', num: newLine++, code }];
          }
          return [];
        });
      });
      const key = JSON.stringify([message.ticketId ?? message.speaker?.id, patch.path]);
      byPath.delete(key);
      byPath.set(key, { file: patch.path, patchId: patch.id, lines,
        added: patch.added ?? lines.filter(line => line.kind === 'add').length,
        removed: patch.removed ?? lines.filter(line => line.kind === 'del').length,
        binary: patch.binary,
      });
    }
  }
  return byPath.size ? [...byPath.values()].reverse() : noDiffs;
}

export interface HistoryEntry {
  id: string;
  message: string;
  author: { name: string };
  at: number;
  body?: string;
  commits?: HistoryEntry[];
}
interface History {
  repositories: Array<{ id: string; label: string }>;
  repository?: string;
  branch?: string;
  branches?: string[];
  commits?: HistoryEntry[];
}
export function useCommitTrail(conversation?: string) {
  const [selection, setSelection] = useState<{ repository?: string; branch?: string }>({});
  const [attempt, setAttempt] = useState(0);
  const [trail, setTrail] = useState<History>();
  const [loading, setLoading] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    if (conversation === undefined) return;
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (conversation) query.set('conversation', conversation);
    if (selection.repository) query.set('repository', selection.repository);
    if (selection.branch) query.set('branch', selection.branch);
    setLoading(true);
    setProblem('');
    request<History>(chat + '/commit-trail?' + query, { signal: controller.signal })
      .then(setTrail)
      .catch(error => { if (!controller.signal.aborted) setProblem(error.message); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [conversation, selection, attempt]);
  const selectRepository = useCallback((repository: string) => setSelection({ repository }), []);
  const selectBranch = useCallback((branch: string) => setSelection({ repository: trail?.repository, branch }), [trail?.repository]);
  return { trail, loading, problem, selectRepository, selectBranch, refresh: () => setAttempt(value => value + 1) };
}
