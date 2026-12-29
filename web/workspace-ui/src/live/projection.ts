import { approvalMessage, harnessQuestion, planningCard } from './request-cards';
import { agentDisplayName, type BotProfile, type ChatMessageAttachment, type ChatMessageItem } from '../data/bots';
import { roppoVariantFor, type MascotVariant } from '../data/mascot-variant';
import { roppoAppearanceForId, type RoppoSkin } from '../../../../src/roppo-palette.ts';
import type { LeadCall, TimelineAssistant } from '../components/preserved/timeline-types';
import type { PreservedProcessEntry } from '../components/preserved/ThinkingActivityCard';
import type { CheckpointRecord, ContextUsageSnapshot, ModelConnection, ScheduledTaskItem } from '../data/harness';
import type { Assistant, Attachment, Bootstrap, Call, Checkpoints, Conversation, HarnessCard, Message, Schedule, Snapshot, TeamUsage, Usage } from './contracts';
import { threadPath } from './api';
import { processDuration, receiptMetadata } from './call-summary';
import { imageReplyGroups } from './image-replies';

export const emptyUsage: ContextUsageSnapshot = { model: '', inputTokens: null, cachedInputTokens: null, capacity: 0 };
export const working = (state?: string) => state === 'running' || state === 'queued' || state === 'cancel_requested';
export const title = (value?: string) => value?.trim() || '新助理';
export const sizeLabel = (n: number) => n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

function assistantName(assistant?: Assistant) {
  return assistant?.name?.trim() || assistant?.title?.trim() || assistant?.template?.trim() || undefined;
}

type TimelineWindow = Pick<TeamUsage, 'role' | 'agentId' | 'inputTokens' | 'cachedInputTokens' | 'capacity'>;
export function timelineAssistants(items: readonly Assistant[], team?: readonly TimelineWindow[]): TimelineAssistant[] {
  const readings = new Map<string, TimelineWindow>();
  for (const row of team ?? []) {
    if (row.agentId && row.role === 'subagent' && row.inputTokens !== null && !readings.has(row.agentId)) readings.set(row.agentId, row);
  }
  return items.map(item => {
    const reading = readings.get(item.id);
    return { ...item, name: assistantName(item), variant: roppoVariantFor(roppoAppearanceForId(item.id)),
      ...(reading && { inputTokens: reading.inputTokens ?? undefined, cachedInputTokens: reading.cachedInputTokens ?? undefined,
        capacity: reading.capacity ?? undefined }) };
  });
}

export function timelineCalls(calls: Call[] = []): LeadCall[] {
  return calls.flatMap(call => {
    if (call.kind !== 'tool' && call.kind !== 'status') return [];
    return [{ ...call, ...receiptMetadata(call), kind: call.kind, action: call.action ?? call.target ?? call.trace?.label ?? call.name }];
  });
}

function toolEntry(call: Call): PreservedProcessEntry {
  const workerName = call.workerName;
  return {
    key: call.id, kind: 'tool', actorLabel: workerName, at: call.timelineAt ?? call.startedAt,
    call: { id: call.id, name: call.name, kind: call.kind === 'status' ? 'status' : 'tool',
      ...receiptMetadata(call), state: call.state, permission: call.permission, runId: call.runId,
      startedAt: call.startedAt, endedAt: call.endedAt,
      target: call.target || call.trace?.label, action: call.action, trace: call.trace, workerName, shellCommand: call.shellCommand,
      analysisImages: call.analysisImages?.map(projectAttachment) },
  };
}

function attachmentUrl(url?: string) {
  return url && /^\/(?:api\/chat\/conversations\/|api\/browser\/screenshots\/)/.test(url) ? url : undefined;
}

function projectAttachment(file: Attachment) {
  return {
    id: file.id, name: file.name, sizeLabel: sizeLabel(file.bytes), url: attachmentUrl(file.url),
    previewUrl: attachmentUrl(file.previewUrl), thumbnailUrl: attachmentUrl(file.thumbnailUrl),
    isImage: file.mimeType?.startsWith('image/') ?? false,
  };
}

function messageAttachments(value: Message, id: string) {
  const files: ChatMessageAttachment[] = (value.attachments ?? []).map(projectAttachment);
  for (const file of value.deliveries ?? []) {
    const delivery = { conversationId: id, deliveryId: file.id };
    const attachment = files.find(item => item.id === file.id);
    if (attachment) {
      attachment.delivery = delivery;
      continue;
    }
    const url = threadPath(id, '/deliveries/' + encodeURIComponent(file.id));
    files.push({ id: file.id, name: file.name, sizeLabel: sizeLabel(file.size), url, delivery,
      previewUrl: file.preview === 'image' ? url + '?preview=1' : undefined, isImage: file.preview === 'image' });
  }
  return files;
}

function message(value: Message, id: string): ChatMessageItem {
  const files = messageAttachments(value, id);
  return {
    id: value.id, role: value.role === 'user' ? 'user' : 'bot',
    text: value.text, createdAt: value.createdAt, streamStatus: value.status,
    ...(value.methodReceipt && { methodReceipt: value.methodReceipt }),
    ...(value.role === 'user' && value.remotePeer && { remotePeer: true as const }),
    ...(value.fileChanges?.length && { diffCard: { runId: value.runId,
      scope: value.ticketId ?? value.speaker?.id ?? 'direct', changes: [...value.fileChanges] } }),
    senderName: value.speaker?.kind === 'worker' ? value.speaker.label : undefined,
    quote: value.quote && {
      messageId: value.quote.unavailable ? undefined : value.quote.messageId,
      origin: value.quote.unavailable ? 'unavailable' : value.quote.remotePeer ? 'remote'
        : value.quote.role === 'user' ? 'self' : undefined,
      speaker: value.quote.speakerId === 'direct' ? agentDisplayName : value.quote.label || value.quote.speaker
        || (value.quote.role === 'assistant' ? agentDisplayName : ''),
      text: value.quote.excerpt ?? value.quote.text ?? '',
    },
    attachments: files.length ? files : undefined,
  };
}

function cardMessage(card: HarnessCard): ChatMessageItem | undefined {
  if (card.kind === 'approval') {
    const args = card.request.args ?? {};
    return { id: 'approval:' + card.id, role: 'bot',
      approvalCard: { id: card.id, title: card.request.name ?? '审批请求', scope: '当前会话',
        command: typeof args.command === 'string' ? args.command : JSON.stringify(args), status: 'pending' } };
  }
  return { id: 'question:' + card.id, role: 'bot', questionCard: harnessQuestion(card) };
}

// Waiting Direct jobs keep their reply lease (and Stop) while the user
// decides. Only the generic typing placeholder depends on this predicate.
export function hasActiveReply(view: Snapshot) {
  const { run, reply, planning } = view;
  const awaitingInput = (id: string) => {
    // Earlier snapshots lack some run IDs. Only associate those with the
    // current turn, so another turn can continue to report independent work.
    const matches = (owner?: string) => (owner ?? run?.id) === id;
    return (run?.id === id && (!working(run.state) || run.state === 'cancel_requested')) ||
      view.systemPermissions?.some(card => matches(card.runId)) ||
      view.harnessCards.some(card => matches(card.runId)) ||
      view.pendingCards?.some(card => matches(card.runId ?? card.request?.runId ?? card.approval?.runId ?? card.question?.runId)) ||
      view.approvals.some(card => matches(card.runId) && (card.state ?? card.status ?? 'pending') === 'pending') ||
      (planning && matches(planning.runId) && (planning.state === 'question' || planning.state === 'review'));
  };
  return (reply?.state === 'running' && !awaitingInput(reply.runId)) ||
    (!!run && working(run.state) && !awaitingInput(run.id));
}

export function transcript(snapshot: Snapshot) {
  const calls = new Map<string, Call[]>();
  for (const call of snapshot.calls ?? []) {
    if (call.kind !== 'tool' && call.kind !== 'status' && call.kind !== 'direct') continue;
    const items = calls.get(call.runId) ?? [];
    items.push(call);
    calls.set(call.runId, items);
  }
  const activity = new Map<string, PreservedProcessEntry[]>();
  for (const value of snapshot.messages) {
    if (value.commentary || value.opening) {
      const entries = activity.get(value.runId) ?? [];
      if (value.text) entries.push({ key: value.id, kind: 'commentary', at: value.timelineAt ?? value.createdAt,
        text: value.text, streamStatus: value.status });
      activity.set(value.runId, entries);
    }
  }
  const result: ChatMessageItem[] = [];
  const earlierImages = new Map<string, Attachment[]>();
  for (const image of snapshot.processImages ?? []) {
    const group = earlierImages.get(image.runId) ?? [];
    group.push(image);
    earlierImages.set(image.runId, group);
  }
  const emitted = new Set<string>();
  const appendActivity = (id: string) => {
    if (emitted.has(id)) return;
    const recorded = calls.get(id) ?? [];
    const entries = [...(activity.get(id) ?? []), ...recorded.filter(call => call.kind !== 'direct').map(toolEntry)];
    const images = earlierImages.get(id);
    if (!entries.length && !images?.length) return;
    entries.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    if (images?.length) {
      const at = entries.at(-1)?.at ?? snapshot.messages.find(message => message.runId === id)?.createdAt;
      entries.push(...images.map(image => toolEntry({
        id: 'capture:' + image.id, runId: id, kind: 'tool', name: 'browser_capture', startedAt: at ?? 0,
        state: 'completed', analysisImages: [image],
      })));
    }
    emitted.add(id);
    const run = snapshot.run?.id === id ? snapshot.run : undefined;
    const duration = processDuration(recorded, run);
    const active = duration.scope !== 'foreground' && working(run?.state);
    result.push({ id: 'activity:' + id, role: 'bot', processActivity: {
      entries, running: active, duration,
      elapsedSeconds: duration.ms === undefined ? undefined : Math.round(duration.ms / 1000),
    } });
  };
  const messages = snapshot.messages.filter(value => !value.commentary && !value.opening);
  // Queue membership must come from the fresh snapshot, even if the
  // message itself is from a previous transcript page.
  const waiting = new Set(snapshot.waitingTurns);
  const deliveredNames = new Map<string, Set<string>>();
  for (const value of messages) {
    if (!value.deliveries?.length) continue;
    const names = deliveredNames.get(value.runId) ?? new Set<string>();
    for (const file of value.deliveries) names.add(file.name);
    deliveredNames.set(value.runId, names);
  }
  for (const { key, message: value, shares } of imageReplyGroups(messages)) {
    if (value.role !== 'user') appendActivity(value.runId);
    const item = message(value, snapshot.conversation.id);
    if (snapshot.conversation.executionMode === 'direct' && value.role === 'user' && !value.remotePeer) {
      const state = value.steeringState ?? (waiting.has(value.runId) ? 'queued' : undefined);
      if (state) item.turnInput = { runId: value.runId, state };
    }
    // Keep adjacent patch receipts compact. Preserve the exact versions, actor
    // and message order instead of collapsing the same path into its last edit.
    const previous = result.at(-1);
    if (item.diffCard && previous?.diffCard && !item.text && !item.attachments && !previous.text && !previous.attachments &&
        item.diffCard.runId === previous.diffCard.runId && item.diffCard.scope === previous.diffCard.scope) {
      previous.diffCard.changes.push(...item.diffCard.changes);
      continue;
    }
    if (value.role === 'assistant' && value.speaker?.kind !== 'worker' && !value.recipient && !item.diffCard) {
      item.workflowPreviews = snapshot.workflowPreviews?.[value.runId];
      item.workflowResults = snapshot.workflowResults?.[value.id]?.map(result => ({
        ...result,
        files: result.files.filter(file => !deliveredNames.get(value.runId)?.has(file.name)),
      }));
      if (item.workflowPreviews?.length || item.workflowResults?.length) {
        item.text = item.text?.replace(/`{3}json\s*[\s\S]*?`{3}/gi, '').trim();
        if (!item.text && !item.workflowPreviews?.length)
          item.text = item.workflowResults?.flatMap(result => result.documents).join('\n\n');
      }
    }
    const plan = planningCard(snapshot.planning, value);
    if (plan) {
      Object.assign(item, plan);
      if (plan.choiceCard) item.text = '';
    }
    if (shares) {
      item.renderKey = key;
      item.imageShares = shares.map(share => ({
        id: share.id,
        files: share === value ? item.attachments ?? [] : messageAttachments(share, snapshot.conversation.id),
      }));
    }
    result.push(item);
  }
  // The host keeps the latest run for context even when newer messages
  // have pushed that completed turn outside the loaded history window.
  const latest = snapshot.run;
  if (latest && (!snapshot.hasMore || working(latest.state) || snapshot.messages.some(item => item.runId === latest.id))) {
    appendActivity(latest.id);
  }
  for (const card of snapshot.harnessCards ?? []) {
    const item = cardMessage(card);
    if (item) result.push(item);
  }
  const harnessIds = new Set(snapshot.harnessCards?.map(card => card.id));
  for (const approval of snapshot.approvals ?? []) {
    const state = approval.state ?? approval.status;
    if (harnessIds.has(approval.id) || state && state !== 'pending') continue;
    result.push(approvalMessage(approval));
  }
  for (const card of snapshot.systemPermissions ?? []) {
    result.push({ id: 'system-permission:' + card.id, role: 'bot',
      systemPermission: { ...card, conversationId: snapshot.conversation.id } });
  }
  return result;
}

export function bot(row: Conversation, snapshot: Snapshot | undefined, variant: MascotVariant | undefined, primary?: string, defaultAppearance: RoppoSkin = 'classic'): BotProfile {
  const view = snapshot?.conversation.id === row.id ? snapshot : undefined;
  const messages = view ? transcript(view) : [];
  const running = working(view?.run?.state);
  return {
    id: row.id, name: row.agentName ?? agentDisplayName, conversationTitle: row.title,
    displayTitle: (row.titleEdited ? row.title : row.agentName) || row.title || agentDisplayName,
    variant: (!row.agentAppearanceSynced ? variant : undefined) ?? roppoVariantFor(row.agentAppearance ??
      (row.id === primary && !row.agentName ? defaultAppearance : roppoAppearanceForId(row.id))),
    isCoordinator: row.id === primary, preview: view?.conversation.preview ?? row.preview ?? '',
    updatedAt: row.updatedAt, forkedFrom: row.forkedFrom,
    statusPopoverText: running ? '正在处理当前请求' : '暂无运行中的请求',
    computerStatus: running ? 'running' : 'sleeping', computerTask: running ? '正在执行' : '空闲',
    routines: (view?.schedules ?? []).map(s => ({ id: s.id, title: s.name, enabled: s.active, scheduleHint: scheduleTime(s) })),
    knowledge: [], messages, quickPrompts: [],
  };
}

export function schedulesFor(snapshot?: Snapshot): ScheduledTaskItem[] {
  return (snapshot?.schedules ?? []).map(s => ({
    id: s.id, title: s.name, cron: scheduleTime(s), target: title(snapshot?.conversation.title), enabled: s.active,
    lastRun: s.lastRun ? new Date(s.lastRun.at).toLocaleString('zh-CN') + ' · ' + s.lastRun.state : '尚未运行',
  }));
}

function scheduleTime(schedule: Schedule) {
  const timing = schedule.timing;
  if (timing.time) return timing.time;
  if (timing.kind === 'once' && timing.startAt && Number.isFinite(Date.parse(timing.startAt))) {
    return new Date(timing.startAt).toLocaleString('zh-CN');
  }
  if (typeof timing.at === 'number') return new Date(timing.at).toLocaleString('zh-CN');
  if (typeof timing.hour === 'number') return [timing.hour, timing.minute ?? 0].map(n => String(n).padStart(2, '0')).join(':');
  return timing.kind ?? '';
}

export function contextUsage(usage: Usage | undefined, team: TeamUsage[] | undefined, snapshot?: Snapshot, window?: number): ContextUsageSnapshot {
  const activity = snapshot?.contextActivity;
  const state = activity && activity.runId === snapshot?.run?.id ? activity.compaction : undefined;
  return {
    ...(usage ?? emptyUsage), capacity: (usage ? usage.capacity : window) ?? 0,
    compaction: state === 'running' && !working(snapshot?.run?.state) ? undefined : state,
    composition: usage?.composition ? { ...usage.composition, toolOutput: usage.composition.toolOutput ?? 0, reasoning: usage.composition.reasoning ?? 0 } : undefined,
    teamActors: team?.flatMap(row => {
      if (row.inputTokens === null || row.activity === usage?.activity) return [];
      const assistant = snapshot?.assistants?.find(a => a.id === row.agentId || a.assistantId === row.agentId);
      return [{ id: row.activity, name: row.role === 'router' ? agentDisplayName : assistantName(assistant) || row.workerId || '子智能体',
        role: row.role, model: row.model ?? '', inputTokens: row.inputTokens,
        cachedInputTokens: row.cachedInputTokens, capacity: row.capacity ?? 0,
        startedAt: row.startedAt, preflight: row.preflight, composition: row.composition ?? undefined, taskLabel: assistant?.shortTitle ?? '' }];
    }),
  };
}

export function checkpoints(page?: Checkpoints): CheckpointRecord[] {
  const byPoint = new Map<string, NonNullable<CheckpointRecord['branches']>>();
  for (const branch of page?.branches ?? []) {
    const siblings = byPoint.get(branch.parent) ?? [];
    siblings.push({ threadId: branch.id, title: title(branch.title), at: branch.at });
    byPoint.set(branch.parent, siblings);
  }
  return (page?.records ?? []).map(point => ({
    ...point, label: point.label || point.text.slice(0, 120), branches: byPoint.get(point.id),
  }));
}

export function modelDefaults(entries: Bootstrap['models']): ModelConnection[] {
  return entries.map(entry => {
    const model = entry.selected?.model ?? entry.model ?? '';
    return { id: entry.backend, label: entry.label, defaultModel: model,
      models: [{ id: model, contextWindow: entry.selected?.contextWindow ?? 0, efforts: entry.selected?.effort ? [entry.selected.effort] : [] }] };
  });
}
