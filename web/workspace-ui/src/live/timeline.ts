import type { Assistant, Call, Message, Snapshot } from './contracts';

type TimelineSource = Pick<Snapshot, 'run' | 'messages' | 'calls' | 'assistants' | 'backgroundRuns' | 'reply'>;
interface Round {
  id: string;
  createdAt: number;
  title: string;
  assistants: Assistant[];
  background: boolean;
}

/** Keep a single run id for the ruler, calls, lanes and usage request. The most
 * recent message may be a solo integration or a request queued behind the team. */
export function collaborationTimeline(view: TimelineSource, pinned?: string,
  earlier: Message[] = [], earlierCalls: Call[] = []) {
  const rounds = new Map<string, Round>();
  const put = (id: string, createdAt: number, assistants: Assistant[], background = false, title = '') => {
    const prior = rounds.get(id);
    rounds.set(id, {
      id, createdAt, title: title || prior?.title || '',
      assistants: assistants.length ? assistants : prior?.assistants ?? [],
      background: background || !!prior?.background,
    });
  };
  const messages = earlier.length ? [...earlier, ...view.messages] : view.messages;
  for (const message of messages) {
    if (message.role === 'user') put(message.runId, message.createdAt, message.assistants ?? [], false,
      message.text.trim().slice(0, 64).replace(/\s+/g, ' '));
  }
  const latest = view.run;
  if (latest) put(latest.id, latest.createdAt, view.assistants ?? []);
  for (const run of view.backgroundRuns ?? []) put(run.id, run.createdAt, run.assistants, run.jobs > 0);
  const choices = [...rounds.values()].sort((a, b) => b.createdAt - a.createdAt);
  const active = (row: Round) => row.background || row.assistants.some(a => a.state === 'starting' || a.state === 'running');
  const live = choices.find(active);
  const auto = live ?? choices.find(row => row.assistants.length) ?? choices[0];
  if (!auto) return;
  const round = (pinned && rounds.get(pinned)) || auto;
  const id = round.id;
  const byId = new Map<string, Call>();
  for (const call of [...earlierCalls, ...view.calls]) if (call.runId === id) byId.set(call.id, call);
  const calls = [...byId.values()].sort((a, b) => a.startedAt - b.startedAt);
  const lead = calls.filter(call => call.kind === 'direct');
  const last = lead.at(-1);
  const current = latest?.id === id ? latest : undefined;
  const foregroundEnd = last?.foregroundEndedAt ?? current?.foregroundEndedAt;
  const leadRunning = !foregroundEnd && (last?.state === 'running' ||
    (view.reply?.runId === id && view.reply.state === 'running') || current?.state === 'running');
  const running = leadRunning || active(round);
  const start = lead[0]?.startedAt ?? current?.startedAt ?? round.createdAt;
  const end = foregroundEnd ?? last?.endedAt ?? current?.endedAt ?? (leadRunning ? undefined :
    Math.max(start, ...messages.filter(m => m.runId === id).map(m => m.createdAt)));
  return { ...round, choices, autoId: auto.id, calls, start, end, running, leadRunning };
}
