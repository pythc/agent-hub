import { useEffect, useState } from 'react';
import type { FileDiffSummary, WorkspaceFileEntry } from '../data/harness';
import { chat, request, threadPath, WorkspaceRequestError } from './api';
import type { Snapshot } from './contracts';
import type { CommitEvidence } from '../../../shared/delivery-evidence';

type FileIndex = { files: { path: string }[]; truncated?: boolean };
type FileReading = { text?: string; truncated?: boolean; binary?: boolean };
type FileContent = FileReading & { problem?: 'missing' | 'failed' };
const inaccessible = (error: unknown) => error instanceof WorkspaceRequestError && [403, 404, 410].includes(error.status);
const noFiles: FileIndex['files'] = [];
const noDiffs: FileDiffSummary[] = [];

export function useFileIndex(conversation: string | undefined, enabled: boolean, refresh = 0) {
  const [index, setIndex] = useState<FileIndex & {
    conversation: string; refresh: number; problem?: string; denied?: boolean;
  }>();
  useEffect(() => {
    if (!conversation || !enabled) { setIndex(undefined); return; }
    const controller = new AbortController();
    request<FileIndex>(threadPath(conversation, '/workbench/files'), { signal: controller.signal, cache: 'no-store' })
      .then(value => {
        if (!controller.signal.aborted) setIndex({ conversation, refresh, files: value.files, truncated: value.truncated });
      })
      .catch(error => {
        if (!controller.signal.aborted) setIndex({ conversation, refresh, files: noFiles,
          problem: error.message || '无法读取文件列表。', denied: inaccessible(error) });
      });
    return () => controller.abort();
  }, [conversation, enabled, refresh]);
  const current = enabled && index?.conversation === conversation ? index : undefined;
  const loading = enabled && !!conversation && current?.refresh !== refresh;
  return { files: current?.files ?? noFiles, truncated: current?.truncated, loading,
    problem: loading ? '' : current?.problem ?? '', denied: current?.denied };
}

export function useWorkspaceFile(conversation?: string, path?: string | null, refresh = 0) {
  const [reading, setReading] = useState<{ key: string; value: WorkspaceFileEntry & FileContent }>();
  const key = JSON.stringify([conversation, path, refresh]);
  useEffect(() => {
    setReading(undefined);
    if (!conversation || !path) return;
    const controller = new AbortController();
    const description = { path, language: path.includes('.') ? path.split('.').at(-1)?.toUpperCase() ?? '' : '', size: '' };
    const commit = (lines: string[], content: FileContent) => {
      if (!controller.signal.aborted) setReading({ key, value: { ...description, ...content, lines } });
    };
    request<FileReading>(threadPath(conversation, '/workbench/file') + '?' + new URLSearchParams({ path }),
      { signal: controller.signal, cache: 'no-store' }).then(value => {
        const lines = value.binary ? ['二进制文件'] : (value.text ?? '').split('\n');
        if (value.truncated) lines.push('…');
        // Never copy a display placeholder, an error message or the truncation marker.
        commit(lines, value.binary ? { binary: true } : { text: value.text, truncated: value.truncated });
      }).catch(error => commit([error.message], { problem: inaccessible(error) ? 'missing' : 'failed' }));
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
  evidence?: CommitEvidence[];
}
interface History {
  repositories: Array<{ id: string; label: string }>;
  repository?: string;
  branch?: string;
  branches?: string[];
  commits?: HistoryEntry[];
  hasMore?: boolean;
  limited?: boolean;
}
type Selection = { repository?: string; branch?: string; offset?: number; cursor?: string };
export function useCommitTrail(conversation?: string) {
  const [selection, setSelection] = useState<Selection>({});
  const [response, setResponse] = useState<{ conversation: string; value: History }>();
  const [loading, setLoading] = useState(true);
  const [problem, setProblem] = useState<'changed' | 'missing' | 'unavailable'>();
  const trail = response && response.conversation === conversation ? response.value : undefined;
  useEffect(() => {
    if (conversation === undefined) { setLoading(false); return; }
    const controller = new AbortController();
    const query = new URLSearchParams();
    if (conversation) query.set('conversation', conversation);
    for (const [key, value] of Object.entries(selection)) if (value) query.set(key, String(value));
    setLoading(true);
    setProblem(undefined);
    request<History>(chat + '/commit-trail?' + query, { signal: controller.signal }).then(value => {
      if (controller.signal.aborted) return;
      setResponse(previous => {
        const prior = previous?.conversation === conversation ? previous.value : undefined;
        if (selection.offset && prior?.commits?.length === selection.offset &&
          prior.commits.at(-1)?.id === selection.cursor && value.repository === prior.repository && value.branch === prior.branch)
          return { conversation, value: { ...value, commits: [...prior.commits, ...(value.commits ?? [])] } };
        return { conversation, value };
      });
    }).catch(error => {
      if (controller.signal.aborted) return;
      const status = error instanceof WorkspaceRequestError ? error.status : 0;
      const problem = status === 409 ? 'changed' : status === 403 || status === 404 ? 'missing' : 'unavailable';
      setProblem(problem);
      if (problem !== 'unavailable' || !selection.offset) setResponse(undefined);
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [conversation, selection]);
  const restart = (scope: Selection) => {
    setProblem(undefined);
    setLoading(true);
    setResponse(undefined);
    setSelection(scope);
  };
  const refresh = () => restart(problem === 'missing' ? {} : { repository: selection.repository, branch: selection.branch });
  const older = () => {
    if (!trail?.commits?.length || !trail.hasMore || trail.limited || loading) return;
    setSelection({ repository: trail.repository, branch: trail.branch,
      cursor: trail.commits.at(-1)!.id, offset: trail.commits.length });
  };
  return { trail, loading, problem, refresh, older,
    selectRepository: (repository: string) => restart({ repository }),
    selectBranch: (branch: string) => restart({ repository: trail?.repository, branch }),
  };
}
