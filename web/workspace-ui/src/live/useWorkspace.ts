import { useConversationHistory } from './useConversationHistory';
import { useConversationDrafts } from './conversation-drafts';
import { checkpointSender } from './checkpoint-history';
import type { CheckpointWorkspace } from './checkpoint-compare';
import { mergeChatCalls } from './call-history';
import { hasMessageReceipt, messageAttempt, uncertainDelivery, type MessageAttempt } from './message-attempt';
import { draftAttachment, useDraftAttachments } from './draft-attachments';
import { questionCommand, type QuestionCard } from './request-cards';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { TimelineUsage } from '../../../../src/usage-contract';
import type { MascotVariant } from '../components/BlobMascot';
import { roppoSkinFor } from '../data/mascot-variant';
import type { ApprovalMode, AttachedFileItem, ChatSkillItem, DirectProject, ModelConnection, QuotedMessageRef, ReasoningEffort } from '../data/harness';
import type { ChoiceOption } from '../data/bots';
import { requestIndicatorMs } from '../data/roppo-request';
import { readTeamFile, savedDraftTeam, saveDraftTeam, teamDraftError, type TeamDraft } from '../../../shared/team-template-draft';
import { chat, command, preferences, reconnectDelays, request, threadPath, visibleEvents, WorkspaceRequestError } from './api';
import type { Attachment, Bootstrap, Conversation, Effort, SkillEntry, Snapshot, TeamUsage, Usage } from './contracts';
import { bot, contextUsage, modelDefaults, schedulesFor, title, working } from './projection';
import { useContextReading } from './useContextReading';
import { collaborationTimeline } from './timeline';

interface Capabilities {
  models: string[];
  catalogUnavailable?: boolean;
  reasoning?: { efforts?: Effort[]; toggle?: boolean; supportsMaxTokens?: boolean; mandatory?: boolean };
}

interface Draft {
  steering?: { runId: string; expectedTurnId: string };
  text: string;
  skill: ChatSkillItem | null;
  planMode: boolean;
  quote: QuotedMessageRef | null;
  attachments: AttachedFileItem[];
}
const teamError = (code: string) => teamDraftError(code, (_en, zh) => zh);
const locale = () => ({ locale: navigator.language, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone });
const validId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const fromLocation = () => {
  const id = location.hash.match(/^#conversation\/([^/]+)(?:\/.*)?$/)?.[1] ?? '';
  return validId.test(id) ? id : '';
};
const fail = (report: (message: string) => void, error: unknown) => {
  if (!(error instanceof DOMException && error.name === 'AbortError')) report(error instanceof Error ? error.message : '操作未完成，请稍后重试。');
};

// Snapshot order belongs to a single visit. Selecting A → B → A must
// invalidate reads from A's first visit, even when the same ID is reused.
const snapshotReads = () => ({ started: 0, applied: 0, latest: undefined as Snapshot | undefined });

function waitingForFirstReply(view?: Snapshot) {
  if (!view?.run) return false;
  const run = view.run;
  if (!working(run.state) || view.systemPermissions?.length || view.harnessCards.length || view.pendingCards?.length ||
    view.approvals.some(card => (card.state ?? card.status) === 'pending') ||
    view.planning?.state === 'review' || view.planning?.state === 'question') return false;
  return !view.messages.some(message => message.runId === run.id && message.role !== 'user' &&
    !message.commentary && !message.opening && message.text.trim()) &&
    !view.calls.some(call => call.runId === run.id && call.kind === 'tool' && call.state === 'running') &&
    !view.publicPlans?.some(plan => plan.todo && plan.live && plan.runId === run.id &&
      plan.steps.some(step => step.state === 'running'));
}

export function useWorkspace(report: (message: string) => void, teamView?: 'branches' | 'context') {
  const [startup, setStartup] = useState<Bootstrap>();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const latestConversations = useRef(conversations);
  latestConversations.current = conversations;
  const [selected, setSelected] = useState(fromLocation);
  const composer = useConversationDrafts(selected);
  const { adopt, remove: removeDraft, settle } = composer;
  const [primary, setPrimary] = useState('');
  const [teamDraft, setTeamDraft] = useState(() => savedDraftTeam(selected || null));
  const [readingTeam, setReadingTeam] = useState(false);
  const teamDrafts = useRef(new Map<string, TeamDraft | null>());
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const reads = useRef(snapshotReads());
  const [sendFork] = useState(checkpointSender);
  const [skills, setSkills] = useState<ChatSkillItem[]>([]);
  const [modelCatalog, setModelCatalog] = useState<ModelConnection[]>([]);
  const [approvalMode, setApproval] = useState<ApprovalMode>('ask');
  const [variants, setVariants] = useState<Record<string, MascotVariant>>(() => preferences.read('variants', {}));
  const capabilityCache = useRef(new Map<string, { result: Promise<Capabilities>; expires: number }>());
  const requestedCapability = useRef(new Map<string, string>());
  const files = useDraftAttachments(selected);
  const { update: updateFiles, detach } = files;
  const [uploading, setUploading] = useState(0);
  const [sending, setSending] = useState('');
  const [requesting, setRequesting] = useState<ReadonlySet<string>>(() => new Set());
  const requestTimers = useRef(new Map<string, number>());
  const [timelineChoice, chooseTimeline] = useState<string>();
  const selection = useRef(selected);
  const pendingCreation = useRef<Promise<Conversation> | undefined>();
  const activeSend = useRef<{ attempt: MessageAttempt; epoch: number; confirm: () => void }>();
  const submitting = useRef(false);
  const [pending, setPending] = useState<MessageAttempt[]>([]);
  const [checking, setChecking] = useState('');
  const receiptCheck = useRef<AbortController>();
  const draftEpoch = useRef(0);
  const removed = useRef(new Set<string>());
  const outstanding = useRef(new Set<MessageAttempt>());
  const receipts = useMemo(() => pending.filter(item => item.conversationId === selected), [pending, selected]);
  // Keep files belonging to unresolved messages out of subsequent requests.
  const attachments = receipts.length ? files.files.filter(file => !receipts.some(item =>
    item.fields.attachments.includes(file.id))) : files.files;
  const forgetAttempt = useCallback((attempt: MessageAttempt) => {
    if (outstanding.current.delete(attempt)) setPending(list => list.filter(item => item !== attempt));
  }, []);
  const acknowledge = useCallback((attempt: MessageAttempt) => {
    forgetAttempt(attempt);
    detach(attempt.conversationId, attempt.fields.attachments);
  }, [detach, forgetAttempt]);
  const current = snapshot?.conversation.id === selected ? snapshot : undefined;
  useEffect(() => {
    for (const attempt of pending) if (hasMessageReceipt(attempt, current)) acknowledge(attempt);
  }, [current, pending, acknowledge]);
  const { reset: resetHistory, earlier, earlierCalls, canLoadOlder, loadingEarlier, loadOlder,
    locateMessage, gapAfter, loadGap } = useConversationHistory(selected, current);
  const selectedRow = current?.conversation ?? conversations.find(item => item.id === selected);
  const rootCall = current?.contextActivity ?? current?.calls.filter(call => call.kind === 'direct' || call.kind === 'router').at(-1);
  const initialModel = !selected ? startup?.models.find(entry => entry.selected) : undefined;
  const contextPath = selected && current ? threadPath(selected, '/context') : initialModel ? chat + '/context' : undefined;
  const { value: usage, failed: windowFailed, refresh: refreshUsage } = useContextReading<Usage>(contextPath,
    [rootCall?.id, rootCall?.usageRevision, current?.run?.state].join(':'),
    selectedRow?.backend ?? initialModel?.backend, selectedRow?.model ?? initialModel?.selected?.model);
  const chatCalls = useMemo(() => current && earlierCalls.length
    ? mergeChatCalls(current, earlierCalls) : current?.calls ?? [], [current, earlierCalls]);
  const timelineRound = useMemo(() => teamView === 'branches' && current
    ? collaborationTimeline({ ...current, calls: chatCalls }, timelineChoice, earlier) : undefined,
    [current, teamView, timelineChoice, earlier, chatCalls]);
  const teamRun = timelineRound?.id;
  const teamPath = selected && teamView && (teamView === 'context' || teamRun)
    ? threadPath(selected, '/team-context') + (teamRun ? '?timeline=1&run=' + encodeURIComponent(teamRun) : '') : undefined;
  const revision = useMemo(() => teamPath ? (timelineRound?.calls ?? current?.calls ?? []).filter(call =>
    call.kind === 'worker' || call.kind === 'subagent' || call.kind === 'router' || (teamRun && call.kind === 'direct'))
    .map(call => [call.id, call.usageRevision, call.state].join(':')).join('|') : '',
    [current?.calls, teamPath, teamRun, timelineRound]);
  const { value: readings, failed: actorsFailed, refresh: refreshTeam } = useContextReading<TeamUsage[] | TimelineUsage>(teamPath, revision);
  const team = Array.isArray(readings) ? readings : undefined;
  const timeline = Array.isArray(readings) ? undefined : readings;
  selection.current = selected;
  const isSending = sending === selected && !!selected;
  const isRunning = isSending || working(current?.run?.state) || current?.reply?.state === 'running';
  const requestingConversations = useMemo(() => {
    if (!selected || (!isSending && !waitingForFirstReply(current)) || requesting.has(selected)) return requesting;
    return new Set([...requesting, selected]);
  }, [current, isSending, requesting, selected]);
  const showRequest = useCallback((id: string) => {
    window.clearTimeout(requestTimers.current.get(id));
    setRequesting(previous => previous.has(id) ? previous : new Set([...previous, id]));
    requestTimers.current.set(id, window.setTimeout(() => {
      requestTimers.current.delete(id);
      setRequesting(previous => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }, requestIndicatorMs));
  }, []);
  useEffect(() => {
    const timers = requestTimers.current;
    return () => { for (const timer of timers.values()) window.clearTimeout(timer); timers.clear(); };
  }, []);
  const canLoadTeam = !!startup && !isRunning && (!selected || (
    selectedRow?.executionMode === 'direct' && !selectedRow.sequence &&
    !selectedRow.archived && !selectedRow.forkedFrom && !selectedRow.team
  ));
  const restoreTeam = useCallback((id: string) => {
    const saved = teamDrafts.current.get(id);
    return saved === undefined ? savedDraftTeam(id || null) : saved;
  }, []);
  const saveTeam = useCallback((id: string, value: TeamDraft | null) => {
    teamDrafts.current.set(id, value);
    saveDraftTeam(id || null, value);
    if (selection.current === id) setTeamDraft(value);
  }, []);
  const loadTeamFile = useCallback(async (file: File) => {
    if (!canLoadTeam) throw new Error(teamError('team_template_requires_new_chat'));
    if (readingTeam) return;
    const id = selection.current;
    setReadingTeam(true);
    try { saveTeam(id, await readTeamFile(file)); }
    catch (error) {
      const reason = error instanceof Error ? teamError(error.message) : undefined;
      throw new Error(reason ?? teamError('team_template_unreadable'));
    } finally { setReadingTeam(false); }
  }, [canLoadTeam, readingTeam, saveTeam]);

  const upsert = useCallback((row: Conversation) => {
    setConversations(list => {
      const previous = list.find(item => item.id === row.id);
      if (previous && (previous.updatedAt > row.updatedAt || previous.sequence > row.sequence)) return list;
      return [{ ...previous, ...row }, ...list.filter(item => item.id !== row.id)].sort((a, b) => b.updatedAt - a.updatedAt);
    });
  }, []);
  const beginDirectorySync = useCallback(() => {
    // Reconcile deletions even after a hidden tab reconnects. A local create
    // or delete that completed during this request wins over its stale snapshot.
    const before = new Set(latestConversations.current.map(row => row.id));
    return ({ conversationIds, assistants }: { conversationIds: string[]; assistants: Conversation[] }) => {
      const visible = new Set(conversationIds ?? before);
      setConversations(rows => {
        const next = new Map(rows.filter(row => !before.has(row.id) || visible.has(row.id)).map(row => [row.id, row]));
        for (const row of assistants) {
          const old = next.get(row.id);
          if (!old && before.has(row.id)) continue;
          if (old && (old.updatedAt > row.updatedAt || old.sequence > row.sequence)) continue;
          next.set(row.id, { ...old, ...row });
        }
        return [...next.values()].sort((a, b) => b.updatedAt - a.updatedAt);
      });
    };
  }, []);
  const select = useCallback((id: string, hash = true) => {
    if (selection.current === id) return;
    receiptCheck.current?.abort();
    reads.current = snapshotReads();
    selection.current = id;
    setSelected(id);
    setTeamDraft(restoreTeam(id));
    resetHistory();
    chooseTimeline(undefined);
    if (hash) history.replaceState(null, '', id ? '/chat#conversation/' + id : '/chat');
  }, [restoreTeam, resetHistory]);
  const refresh = useCallback(async (id = selection.current, signal?: AbortSignal) => {
    if (!id || selection.current !== id) return;
    const batch = reads.current;
    const order = ++batch.started;
    const view = await request<Snapshot>(threadPath(id) + '?withPending=1&workspacePreview=1&toolCommands=1', { signal });
    if (signal?.aborted || reads.current !== batch || view.conversation.id !== id) return;
    // A matching user message proves admission even if a newer snapshot
    // has already paged it out. Never infer admission from the run state.
    const sending = activeSend.current;
    if (sending && sending.epoch === draftEpoch.current && !removed.current.has(id) &&
      hasMessageReceipt(sending.attempt, view)) sending.confirm();
    // Commands, receipt checks and SSE reads can finish out of order, even
    // when message sequences tie. Only the newest successful read goes on screen.
    if (order < batch.applied) return view;
    batch.applied = order;
    batch.latest = view;
    setSnapshot(view);
    upsert(view.conversation);
    return view;
  }, [upsert]);

  const reloadWorkspace = useCallback(async (signal?: AbortSignal) => {
    const data = await request<Bootstrap>(chat + '/workspace-bootstrap?recent=1', { signal });
    if (signal?.aborted) return;
    setStartup(data);
    setConversations(data.conversations);
    setApproval(data.approvalMode);
    capabilityCache.current.clear();
    setModelCatalog(modelDefaults(data.models));
    const first = data.conversations.find(item => item.id === data.preferredId && !item.forkedFrom)
      ?? data.conversations.find(item => !item.forkedFrom) ?? data.conversations[0];
    setPrimary(first?.id ?? '');
    if (!data.conversations.some(item => item.id === selection.current))
      select(first?.id ?? '', !location.hash.startsWith('#roppo-room/'));
  }, [select]);
  useEffect(() => {
    const controller = new AbortController();
    void reloadWorkspace(controller.signal).catch(error => fail(report, error));
    const follow = () => { const id = fromLocation(); if (id) select(id, false); };
    window.addEventListener('hashchange', follow);
    return () => { controller.abort(); window.removeEventListener('hashchange', follow); };
  }, [report, reloadWorkspace, select]);

  const hasOtherConversations = conversations.length > 1;
  const needsMorePreviews = (startup?.conversations.length ?? 0) > 40;
  const reloadModels = useCallback(async (signal?: AbortSignal) => {
    const models = await request<Bootstrap['models']>(chat + '/direct-models', { signal });
    if (signal?.aborted) return;
    capabilityCache.current.clear();
    setStartup(data => data && { ...data, models });
    setModelCatalog(modelDefaults(models));
  }, []);
  useEffect(() => {
    if (!hasOtherConversations) return;
    const controller = new AbortController();
    let inFlight = false;
    const refreshPreviews = async () => {
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      try {
        const data = await request<{ previews: Array<Required<Pick<Conversation, 'id' | 'sequence' | 'updatedAt' | 'preview'>>> }>(
          chat + '/workspace-previews', { signal: controller.signal });
        if (controller.signal.aborted) return;
        const byId = new Map(data.previews.map(item => [item.id, item]));
        setConversations(rows => {
          let changed = false;
          const next = rows.map(row => {
            const item = byId.get(row.id);
            if (!item || item.sequence < row.sequence || item.updatedAt < row.updatedAt || item.preview === row.preview) return row;
            changed = true;
            return { ...row, preview: item.preview };
          });
          return changed ? next : rows;
        });
      } catch { /* A disconnected tab can retry the next time it is visible. */ }
      finally { inFlight = false; }
    };
    window.addEventListener('focus', refreshPreviews);
    document.addEventListener('visibilitychange', refreshPreviews);
    // Defer older previews until after the selected conversation has had a head start.
    const initial = needsMorePreviews ? window.setTimeout(refreshPreviews, 600) : undefined;
    const timer = window.setInterval(refreshPreviews, 30_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.clearTimeout(initial);
      window.removeEventListener('focus', refreshPreviews);
      document.removeEventListener('visibilitychange', refreshPreviews);
    };
  }, [hasOtherConversations, needsMorePreviews]);

  // The event stream carries revision notices. Read one ownership-checked snapshot
  // at a time and coalesce notices received while the request is in flight.
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    let busy = false;
    let dirty = false;
    let timer = 0;
    let retry = 0;
    let failures = 0;
    const read = async () => {
      if (controller.signal.aborted) return;
      if (busy) { dirty = true; return; }
      window.clearTimeout(retry);
      busy = true;
      try {
        await refresh(selected, controller.signal);
        failures = 0;
      } catch (error) {
        if (controller.signal.aborted || selection.current !== selected) return;
        if (error instanceof WorkspaceRequestError && (error.code === 'conversation_missing' || error.code === 'conversation_reset')) {
          reads.current = snapshotReads();
          setSnapshot(undefined);
          await reloadWorkspace(controller.signal).catch(reason => fail(report, reason));
        } else {
          // SSE only announces changes. A single failed GET can otherwise
          // leave an idle chat blank until another message arrives.
          const transient = error instanceof TypeError ||
            error instanceof WorkspaceRequestError && (error.status === 408 || error.status >= 500);
          const delay = transient ? reconnectDelays[failures++] : undefined;
          if (delay === undefined) fail(report, error);
          else if (!dirty) retry = window.setTimeout(() => {
            if (document.visibilityState === 'visible') void read();
          }, delay);
        }
      } finally {
        busy = false;
        if (dirty && !controller.signal.aborted) { dirty = false; schedule(); }
      }
    };
    const schedule = () => {
      if (!timer) timer = window.setTimeout(() => { timer = 0; void read(); }, 80);
    };
    let first = true;
    const unsubscribe = visibleEvents(threadPath(selected, '/events'), stream => {
      // Every new stream announces the current revision. 'open' alone is not a change.
      stream.addEventListener('change', () => {
        if (!first) return schedule();
        window.clearTimeout(timer);
        timer = 0;
        first = false;
        void read();
      });
      stream.addEventListener('reset', () => location.reload());
      // A conversation removed while hidden can reject the stream before it opens.
      stream.addEventListener('error', () => {
        if (stream.readyState === EventSource.CLOSED && !controller.signal.aborted) schedule();
      });
    });
    // A buffered or unavailable stream must not prevent an ordinary HTTP read.
    if (first) timer = window.setTimeout(() => { first = false; timer = 0; void read(); }, 180);
    return () => { controller.abort(); unsubscribe(); window.clearTimeout(timer); window.clearTimeout(retry); };
  }, [selected, refresh, reloadWorkspace, report]);

  const shouldLoadSkills = !!selected || !!startup;
  useEffect(() => {
    if (!shouldLoadSkills) return;
    const controller = new AbortController();
    const query = selected ? '?conversation=' + encodeURIComponent(selected) : '';
    request<{ items: SkillEntry[] }>(chat + '/skills' + query, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setSkills(data.items.map(item => ({
        id: item.id, name: item.name, description: item.description ?? '', source: item.source ?? '',
        promptHint: '按技能 ' + item.name + ' 处理。',
      })));
    }).catch(() => {});
    return () => controller.abort();
  }, [selected, shouldLoadSkills]);

  const loadCapabilities = useCallback(async (backend?: string) => {
    if (!backend) return;
    const info = startup?.models.find(item => item.backend === backend);
    if (!info) return;
    const model = selectedRow?.backend === backend ? selectedRow.model : info.selected?.model ?? info.model;
    const params = new URLSearchParams({ backend, ...(model ? { model } : {}) });
    const allowed = new Set<Effort>(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
    const key = params.toString();
    const cache = capabilityCache.current;
    // Switching between two models on one connection may complete out of order.
    requestedCapability.current.set(backend, key);
    let entry = cache.get(key);
    if (!entry || entry.expires <= Date.now()) {
      if (!entry && cache.size >= 32) cache.delete(cache.keys().next().value!);
      const result = request<Capabilities>('/model-connections/capabilities?' + key);
      entry = { result, expires: Date.now() + 120_000 };
      cache.set(key, entry);
      void result.catch(() => {
        if (cache.get(key) === entry) cache.delete(key);
      });
    }
    const data = await entry.result;
    if (data.catalogUnavailable) entry.expires = Math.min(entry.expires, Date.now() + 10_000);
    if (cache.get(key) !== entry || requestedCapability.current.get(backend) !== key) return;
    setModelCatalog(items => items.map(item => item.id !== backend ? item : {
      ...item,
      models: Array.from(new Set([model ?? item.defaultModel, ...data.models])).filter(Boolean).map(id => ({
        id, contextWindow: (selectedRow?.backend === backend && selectedRow.model === id ? usage?.capacity : undefined)
          ?? (info.selected?.model === id ? info.selected.contextWindow : undefined) ?? 0,
        efforts: id === model ? [
          ...(data.reasoning?.efforts ?? []).filter(effort => allowed.has(effort)),
          ...(data.reasoning?.toggle ? ['enabled' as const] : []),
        ] : [],
        supportsMaxTokens: id === model && data.reasoning?.supportsMaxTokens,
        mandatory: id === model && data.reasoning?.mandatory,
      })),
    }));
  }, [startup, selectedRow?.backend, selectedRow?.model, usage?.capacity]);

  const setPersonalization = useCallback((personalization: NonNullable<Bootstrap['personalization']>) => {
    setStartup(data => data && { ...data, personalization });
  }, []);
  const applyVariant = useCallback((id: string, next: MascotVariant) => {
    if (latestConversations.current.find(row => row.id === id)?.agentName) {
      void command<Conversation>(threadPath(id), { appearance: roppoSkinFor(next) }, 'PATCH')
        .then(upsert).catch(error => fail(report, error));
      return;
    }
    setVariants(prev => {
      const value = { ...prev, [id]: next };
      preferences.write('variants', value);
      return value;
    });
  }, [report, upsert]);
  const adoptInitialDraft = useCallback((id: string) => {
    adopt(id);
    const template = restoreTeam('');
    if (!template) return;
    saveTeam(id, template);
    saveTeam('', null);
  }, [adopt, restoreTeam, saveTeam]);
  const create = useCallback(async (options?: { project?: DirectProject; name?: string; variant?: MascotVariant }) => {
    const name = options?.name?.trim();
    const assistantSkin = !options?.project && name && options?.variant ? roppoSkinFor(options.variant) : undefined;
    // The empty workspace renders a placeholder coordinator. Give it its own
    // conversation before adding the first assistant, even on a second tab.
    if (assistantSkin && !latestConversations.current.some(row => !row.project && !row.forkedFrom)) {
      const { conversation } = await command<{ conversation: Conversation }>(chat + '/space?mode=direct', {});
      upsert(conversation);
      setPrimary(conversation.id);
      if (!selection.current) {
        adoptInitialDraft(conversation.id);
        select(conversation.id);
      }
    }
    const row = options?.project
      ? await command<Conversation>(chat + '/projects', { sourceId: options.project.id })
      : assistantSkin
        ? await command<Conversation>(chat + '/roppos/assistants', { name, appearance: assistantSkin })
        : await command<Conversation>(chat + '/conversations?mode=direct', {});
    const renamed = name && !assistantSkin
      ? await command<Conversation>(threadPath(row.id), { title: name }, 'PATCH')
      : row;
    upsert(renamed);
    setPrimary(prev => prev || renamed.id);
    if (options?.variant && !assistantSkin) applyVariant(renamed.id, options.variant);
    select(renamed.id);
    return renamed;
  }, [select, upsert, applyVariant, adoptInitialDraft]);
  const ensureThread = useCallback(async () => {
    if (selection.current) return selection.current;
    const running = pendingCreation.current ??= create();
    try {
      const row = await running;
      adoptInitialDraft(row.id);
      return row.id;
    } finally {
      if (pendingCreation.current === running) pendingCreation.current = undefined;
    }
  }, [create, adoptInitialDraft]);
  const rename = useCallback(async (id: string, heading: string) => {
    const row = await command<Conversation>(threadPath(id), { title: heading }, 'PATCH');
    upsert(row);
    setSnapshot(view => view?.conversation.id === id &&
      view.conversation.sequence <= row.sequence && view.conversation.updatedAt <= row.updatedAt
      ? { ...view, conversation: { ...view.conversation, ...row } } : view);
  }, [upsert]);
  const remove = useCallback(async (id: string) => {
    await request(threadPath(id), { method: 'DELETE' });
    if (restoreTeam(id)) saveTeam(id, null);
    removeDraft(id);
    removed.current.add(id);
    updateFiles({ type: 'forget', id });
    for (const attempt of outstanding.current) if (attempt.conversationId === id) forgetAttempt(attempt);
    const remaining = conversations.filter(item => item.id !== id);
    setConversations(list => list.filter(item => item.id !== id));
    setPrimary(prev => prev === id ? (remaining.find(item => !item.forkedFrom) ?? remaining[0])?.id ?? '' : prev);
    if (selection.current === id) select(remaining[0]?.id ?? '');
  }, [conversations, restoreTeam, saveTeam, select, removeDraft, updateFiles, forgetAttempt]);
  const chooseModel = useCallback(async (backendId: string, model: string, effort: ReasoningEffort | null, tokens?: number) => {
    if (effort === 'budget' && !tokens) return;
    const reasoningControl = effort === 'enabled' ? true : effort === 'budget' ? tokens : undefined;
    // A quick send or upload while choosing the first model must join its
    // conversation creation, not race it by starting a second default chat.
    let id = selection.current;
    if (!id && pendingCreation.current) {
      id = (await pendingCreation.current).id;
      if (selection.current !== id) return;
    }
    const path = id ? threadPath(id, '/model') : chat + '/direct-models';
    const request = command<Conversation>(path, { backendId, ...(model ? { model } : {}), effort: reasoningControl ? null : effort, reasoningControl });
    if (!id) pendingCreation.current = request;
    try {
      const row = await request;
      upsert(row);
      if (selection.current !== id) return;
      if (row.id === id) await refresh(row.id);
      else {
        if (!id) {
          adoptInitialDraft(row.id);
          setPrimary(previous => previous || row.id);
        }
        select(row.id);
      }
    } finally {
      if (pendingCreation.current === request) pendingCreation.current = undefined;
    }
  }, [adoptInitialDraft, refresh, select, upsert]);
  const setModelLock = useCallback(async (id: string, locked: boolean) => {
    const row = await command<Conversation>(threadPath(id, '/model-lock'), { locked });
    upsert({ ...row, modelLocked: !!row.modelLocked });
    if (selection.current === id) await refresh(id);
  }, [refresh, upsert]);
  const changeApproval = useCallback(async (mode: ApprovalMode) => {
    const value = await command<{ approvalMode: ApprovalMode }>(chat + '/space', { approvalMode: mode }, 'PATCH');
    setApproval(value.approvalMode);
  }, []);

  const upload = useCallback(async (files: AttachedFileItem[]) => {
    setUploading(count => count + 1);
    try {
      const id = await ensureThread();
      const uploaded = await Promise.allSettled(files.map(async draft => {
        if (!draft.file) throw new Error('附件没有可上传的文件内容。');
        const file = draft.file;
        return request<Attachment>(threadPath(id, '/attachments/' + draft.id) + '?name=' + encodeURIComponent(file.name),
          { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
      }));
      if (!removed.current.has(id)) updateFiles({ type: 'add', id, files: uploaded.flatMap(item =>
        item.status === 'fulfilled' ? [draftAttachment(item.value, id)] : []) });
      const rejected = uploaded.find(item => item.status === 'rejected');
      if (rejected?.status === 'rejected') throw rejected.reason;
    } finally { setUploading(count => count - 1); }
  }, [ensureThread, updateFiles]);
  const removeAttachment = useCallback(async (id: string) => {
    const target = selection.current;
    await request(threadPath(target, '/attachments/' + encodeURIComponent(id)), { method: 'DELETE' });
    detach(target, [id]);
  }, [detach]);
  const transmit = useCallback(async (attempt: MessageAttempt) => {
    const { conversationId: id, route, body } = attempt;
    const epoch = draftEpoch.current;
    const retry = outstanding.current.has(attempt);
    const receipt = new Promise<void>(confirm => { activeSend.current = { attempt, epoch, confirm }; });
    setSending(id);
    showRequest(id);
    try {
      // Settle once. A delayed POST response must not affect the next draft or its Stop target.
      await Promise.race([command(threadPath(id, route), body), receipt]);
      acknowledge(attempt);
      if (selection.current === id) chooseTimeline(undefined);
      return true;
    } catch (error) {
      // An event-stream snapshot can confirm a retry before its HTTP reply.
      if (retry && !outstanding.current.has(attempt)) return epoch === draftEpoch.current && !removed.current.has(id);
      if (!uncertainDelivery(error)) throw error;
      if (epoch === draftEpoch.current && !removed.current.has(id) && !outstanding.current.has(attempt)) {
        outstanding.current.add(attempt);
        setPending(list => [...list, attempt]);
      }
      return false;
    } finally {
      activeSend.current = undefined;
      setSending('');
    }
  }, [acknowledge, showRequest]);

  // Only the explicit retry button can repeat an unknown write. Check for an
  // already committed user message first, then use the original path and body.
  useEffect(() => () => receiptCheck.current?.abort(), []);
  const checkDelivery = async (attempt: MessageAttempt, retry: boolean) => {
    const id = attempt.conversationId;
    if (receiptCheck.current || selection.current !== id || !outstanding.current.has(attempt)) return;
    const controller = new AbortController();
    receiptCheck.current = controller;
    setChecking(attempt.clientMessageId);
    try {
      const view = await refresh(id, AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]));
      if (!view || controller.signal.aborted || !outstanding.current.has(attempt)) return;
      // Either snapshot may include a receipt already outside the other's page.
      if (hasMessageReceipt(attempt, view) || hasMessageReceipt(attempt, reads.current.latest)) {
        acknowledge(attempt);
        return true;
      }
      if (!retry) return false;
      if (submitting.current) throw new Error('消息正在提交。');
      submitting.current = true;
      try {
        const accepted = await transmit(attempt);
        void refresh(id).catch(error => fail(report, error));
        if (!controller.signal.aborted) return accepted;
      } finally { submitting.current = false; }
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      receiptCheck.current = undefined;
      setChecking('');
    }
  };

  const send = useCallback(async (draft: Draft, newAssistantId?: string, onTarget?: (id: string) => void) => {
    const team = newAssistantId ? undefined : teamDraft;
    if (uploading) throw new Error('附件仍在上传。');
    if (onTarget && files.status !== 'ready') throw new Error('请先确认草稿附件。');
    if (readingTeam) throw new Error('正在读取团队模板。');
    if (team && draft.planMode) throw new Error(teamError('team_template_requires_direct'));
    if (submitting.current) throw new Error('消息正在提交。');
    submitting.current = true;
    let id = newAssistantId ?? selection.current;
    const epoch = draftEpoch.current;
    try {
      id = newAssistantId ?? await ensureThread();
      onTarget?.(id);
      if (team && !canLoadTeam) throw new Error(teamError('team_template_requires_new_chat'));
      const fields = {
        ...(draft.steering && { steering: draft.steering }),
        text: draft.text,
        ...(draft.skill ? { skillId: draft.skill.id } : {}),
        ...(team ? { teamTemplate: team.source } : {}),
        ...(draft.quote ? { quote: { messageId: draft.quote.messageId } } : {}),
        ...(draft.planMode ? { startPlan: true } : {}),
        attachments: draft.attachments.filter(file => file.conversationId === id).map(file => file.id),
      };
      const planningId = !newAssistantId && current?.planning?.state === 'question' ? current.planning.id : undefined;
      const attempt = messageAttempt(id, fields, planningId, undefined, locale());
      const accepted = await transmit(attempt);
      const savedTeam = restoreTeam(id);
      if (team && savedTeam?.source === team.source && savedTeam.name === team.name) saveTeam(id, null);
      // A pending write owns its own immutable copy. Never put its text back
      // into the next turn, where Enter might be interpreted as steering.
      if (onTarget && epoch === draftEpoch.current && !removed.current.has(id)) settle(id, draft, true);
      void refresh(id).catch(error => fail(report, error));
      return accepted && selection.current === id;
    } catch (error) {
      if (!onTarget && selection.current !== id) { fail(report, error); return false; }
      const reason = error instanceof WorkspaceRequestError ? teamError(error.code) : undefined;
      if (reason) throw new Error(reason);
      throw error;
    } finally { submitting.current = false; }
  }, [canLoadTeam, current, ensureThread, files.status, readingTeam, refresh, report, restoreTeam, saveTeam, settle, teamDraft, transmit, uploading]);
  const submit = useCallback(async (draft: Draft) => {
    const epoch = draftEpoch.current;
    let id = selection.current;
    try { await send(draft, undefined, target => { id = target; }); }
    catch (error) {
      if (draftEpoch.current === epoch && !removed.current.has(id))
        settle(id, { ...draft, text: composer.text || draft.text, patches: composer.patches }, false);
      throw error;
    }
  }, [send, settle, composer.text, composer.patches]);
  const stop = useCallback(async (target = selection.current) => {
    if (!target) return;
    const sending = activeSend.current?.attempt;
    if (sending?.route === '/messages' && sending.conversationId === target) {
      await command(threadPath(target, '/cancel'), { clientMessageId: sending.clientMessageId });
    } else {
      const view = current?.conversation.id === target ? current : await request<Snapshot>(threadPath(target));
      const runId = view?.conversation.executionMode === 'direct' && view.reply?.state === 'running'
        ? view.reply.runId : view?.run?.id;
      if (runId) await command(threadPath(target, '/cancel'), { runId });
    }
    await refresh(target);
  }, [current, refresh]);

  const answerApproval = useCallback(async (cardId: string, approve: boolean) => {
    const id = selection.current;
    const card = current?.harnessCards?.find(item => item.id === cardId && item.kind === 'approval');
    await (card
      ? command(threadPath(id, '/harness-cards'), { runId: card.runId, id: cardId, kind: 'approval', decision: approve ? 'allow' : 'deny' })
      : command(threadPath(id, '/approvals'), { id: cardId, value: approve ? 'accept' : 'decline' }));
    await refresh(id);
  }, [current?.harnessCards, refresh]);
  const answerQuestion = useCallback(async (card: QuestionCard, answers: string[]) => {
    const id = selection.current;
    const request = questionCommand(card, answers);
    if (!request || id !== current?.conversation.id) throw new Error('请检查问题状态和答复内容。');
    await command(threadPath(id, request.route), request.body);
    await refresh(id).catch(error => fail(report, error));
  }, [current?.conversation.id, refresh, report]);
  const answerChoice = useCallback(async (cardId: string, choice: ChoiceOption) => {
    const id = selection.current;
    await command(threadPath(id, '/decisions'), { messageId: cardId, answer: choice.label, ...locale() });
    await refresh(id);
  }, [refresh]);
  const cancelPlan = useCallback(async (planId: string) => {
    const id = selection.current;
    await command(threadPath(id, '/planning'), { planId, action: 'cancel' });
    await refresh(id);
  }, [refresh]);
  const confirmPlan = useCallback(async (messageId: string) => {
    const id = selection.current;
    await command(threadPath(id, '/planning'), { messageId, action: 'confirm' });
    await refresh(id);
  }, [refresh]);
  const loadInspector = useCallback(async (_target: 'context') => {
    if (selection.current) await Promise.all([refreshUsage(), refreshTeam()]);
  }, [refreshUsage, refreshTeam]);
  const fork = useCallback(async (conversation: string, point: string, workspace: CheckpointWorkspace | undefined, signal: AbortSignal) => {
    if (signal.aborted || selection.current !== conversation) return false;
    const branch = await sendFork(conversation, point, workspace);
    upsert(branch);
    // Navigating away detaches the UI, never attempts to cancel a committed write.
    if (signal.aborted || selection.current !== conversation) return false;
    select(branch.id);
    return true;
  }, [select, upsert, sendFork]);
  const changeSchedule = useCallback(async (id: string, action: 'toggle' | 'run') => {
    const target = selection.current;
    const schedule = current?.schedules?.find(item => item.id === id);
    if (!schedule) return;
    await command(threadPath(target, '/schedules'), {
      id, operationId: crypto.randomUUID(), expectedRevision: schedule.revision,
      ...(action === 'run' ? { runNow: true } : { active: !schedule.active }),
    }, 'PATCH');
    await refresh(target);
  }, [current?.schedules, refresh]);
  const bots = useMemo(() => {
    const view = current && earlier.length ? {
      ...current,
      messages: [...earlier.filter(item => !current.messages.some(last => last.id === item.id)), ...current.messages],
      calls: chatCalls,
    } : current;
    return conversations.map(value => bot(value, view, variants[value.id], primary, startup?.personalization?.preferences?.appearance));
  }, [conversations, current, earlier, chatCalls, variants, primary, startup?.personalization?.preferences?.appearance]);

  return {
    roppoRoomsEnabled: startup?.roppoRooms === true, beginDirectorySync,
    composer, submit, clearComposer: () => {
      draftEpoch.current++;
      receiptCheck.current?.abort();
      composer.clear();
      outstanding.current.clear();
      setPending([]);
    },
    receipts, checking, checkDelivery, forgetAttempt,
    attachmentStatus: files.status, reloadAttachments: files.retry, useShownAttachments: files.useShown,
    bots, selected, select, selectedRow, current, skills, modelCatalog, loadCapabilities, reloadModels, reloadWorkspace, approvalMode,
    personalization: startup?.personalization, setPersonalization,
    projects: (startup?.projects ?? []).map(item => ({ id: item.id, label: item.label ?? item.cwd.split('/').at(-1) ?? item.id,
      cwd: item.cwd, branch: '' } satisfies DirectProject)),
    connectors: (startup?.tools ?? []).map(item => ({ id: item.id, name: item.label, category: item.transport,
      connected: item.enabled, statusText: item.enabled ? '已启用' : '已停用', latencyMs: 0 })),
    title: title(selectedRow?.title), user: startup?.user?.displayName,
    effort: selectedRow?.reasoningControl === true ? 'enabled' as const
      : typeof selectedRow?.reasoningControl === 'number' ? 'budget' as const
      : (selected ? selectedRow?.effort : startup?.models[0]?.selected?.effort) ?? null,
    isRunning, isSending, requestingConversations, canLoadTeam, teamDraft, readingTeam, loadTeamFile,
    removeTeamDraft: () => saveTeam(selection.current, null),
    attachments, upload, removeAttachment, uploading: uploading > 0,
    create, ensureThread, rename, remove, chooseModel, setModelLock, changeApproval, send, stop, answerApproval, answerQuestion, answerChoice, confirmPlan, cancelPlan, refresh,
    applyVariant, usage: contextUsage(usage, team, current, initialModel?.selected?.contextWindow ?? undefined), loadInspector, fork, loadOlder,
    timeline, timelineRound, chooseTimeline, contextHistory: earlier,
    contextProblem: windowFailed || (teamView === 'context' && actorsFailed),
    canLoadOlder, loadingEarlier, locateMessage, gapAfter, loadGap,
    schedules: schedulesFor(current), changeSchedule, report,
  };
}
