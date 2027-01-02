import type { LeadCall, TimelineAssistant } from './timeline-types.ts';
import { visibleCall } from '../../live/call-observation.ts';
import { delegatedByLead } from './assistant-lanes.ts';

type Period = { id: string; start: number; end?: number };
type ToolPeriod = Period & { kind: 'tool'; calls: [LeadCall, ...LeadCall[]] };
export type LeadPeriod =
  | (Period & { kind: 'plan' })
  | (Period & { kind: 'summarize' })
  | ToolPeriod;

type Event =
  | { at: number; kind: 'collect' | 'fork' }
  | { at: number; kind: 'tool'; call: LeadCall };

export function leadTimeline(
  assistants: readonly TimelineAssistant[],
  calls: readonly LeadCall[],
  start?: number,
  end?: number
): LeadPeriod[] {
  const runId = assistants[0]?.runId ?? calls[0]?.runId;
  if (!runId) return [];
  const events: Event[] = [];
  const direct = assistants.filter(delegatedByLead);
  for (const assistant of direct) {
    events.push({ kind: 'fork', at: assistant.createdAt });
    if (assistant.collectedAt !== undefined) {
      events.push({ kind: 'collect', at: assistant.collectedAt });
    }
  }
  for (const call of calls) {
    if (
      call.runId === runId &&
      visibleCall(call) &&
      !call.agentId &&
      call.name !== 'task_progress_update'
    ) {
      events.push({ kind: 'tool', at: call.startedAt, call });
    }
  }
  // A tool or new fork can begin immediately after collection, including in the same millisecond.
  const order = { collect: 0, tool: 1, fork: 2 };
  events.sort((a, b) => a.at - b.at || order[a.kind] - order[b.kind]);

  const periods: LeadPeriod[] = [];
  let phase: 'plan' | 'summarize' | undefined =
    start === undefined || !direct.length ? undefined : 'plan';
  let cursor = start ?? -Infinity;
  let busyUntil = cursor;
  let previousTool: ToolPeriod | undefined;
  const closePhase = (stop?: number) => {
    if (phase && Number.isFinite(cursor) && (stop === undefined || cursor < stop)) {
      periods.push({ kind: phase, id: phase + ':' + cursor, start: cursor, end: stop });
    }
  };

  for (const event of events) {
    if (end !== undefined && event.at > end) break;
    if (event.kind === 'collect' && phase === 'summarize') continue;
    closePhase(event.at);
    if (event.kind === 'tool') {
      const { call } = event;
      // Unknown and receipt-only durations are points on the ruler. Extending
      // one to the end of the turn would create fictitious parallel calls.
      const observed = call.reported || call.state === 'interrupted' ? undefined : call.endedAt;
      const stop = call.state === 'running' ? end : Math.max(call.startedAt, observed ?? call.startedAt);
      const callEnd = end === undefined ? stop : Math.min(stop ?? end, end);
      const dispatch = call.name === 'direct_delegate' || call.name === 'agent_spawn';
      if (!dispatch) {
        // Keep simultaneous tool calls readable in the single lead lane.
        if (previousTool && (previousTool.end ?? Infinity) > event.at) {
          previousTool.calls.push(call);
          previousTool.end =
            previousTool.end === undefined || callEnd === undefined
              ? undefined
              : Math.max(previousTool.end, callEnd);
        } else {
          previousTool = {
            kind: 'tool',
            id: call.id,
            start: event.at,
            end: callEnd,
            calls: [call],
          };
          periods.push(previousTool);
        }
      }
      busyUntil = Math.max(busyUntil, callEnd ?? Infinity);
      if (dispatch) phase = undefined;
    } else {
      phase = event.kind === 'collect' ? 'summarize' : undefined;
    }
    cursor = Math.max(event.at, busyUntil);
  }
  closePhase(end);
  return periods;
}
