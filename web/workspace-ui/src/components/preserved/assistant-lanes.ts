import type { AssistantPeerEvent, TimelineAssistant } from './timeline-types.ts';

type Parent = Pick<
  TimelineAssistant,
  'runId' | 'parentAssistantId' | 'delegationDepth' | 'parentTaskId'
>;

export function delegatedByLead(row: Parent) {
  return (
    (!row.parentTaskId || row.parentTaskId === row.runId) &&
    !row.parentAssistantId &&
    (row.delegationDepth ?? 1) === 1
  );
}

export interface AssistantLane extends TimelineAssistant {
  index: number;
  ordinal: number;
  depth: number;
  // The lead has index -1. An absent parent belongs outside this timeline.
  parentIndex?: number;
}

export function assistantLanes(
  assistants: readonly TimelineAssistant[]
): AssistantLane[] {
  const items = assistants.map((assistant, ordinal) => ({ assistant, ordinal }));
  const byId = new Map(items.map((item) => [item.assistant.id, item]));
  const children = new Map<string, typeof items>();
  const roots: typeof items = [];
  for (const item of items) {
    const parent = byId.get(item.assistant.parentTaskId ?? '');
    if (!parent || parent === item) {
      roots.push(item);
      continue;
    }
    const siblings = children.get(parent.assistant.id) ?? [];
    siblings.push(item);
    children.set(parent.assistant.id, siblings);
  }
  const rows: AssistantLane[] = [];
  const seen = new Set<string>();
  function visit(item: (typeof items)[number], parent?: AssistantLane) {
    const { assistant, ordinal } = item;
    if (seen.has(assistant.id)) return;
    seen.add(assistant.id);
    const fromLead = delegatedByLead(assistant);
    const row: AssistantLane = {
      ...assistant,
      ordinal,
      index: rows.length,
      parentIndex: parent?.index ?? (fromLead ? -1 : undefined),
      depth: parent
        ? parent.depth + 1
        : assistant.delegationDepth ?? (fromLead ? 1 : 2),
    };
    rows.push(row);
    for (const child of children.get(assistant.id) ?? []) visit(child, row);
  }
  for (const root of roots) visit(root);
  for (const item of items) if (!seen.has(item.assistant.id)) visit(item);
  return rows;
}

export interface VisibleAssistantLane extends AssistantLane {
  groupParentIndex?: number;
  childCount: number;
  exiting: boolean;
}

export function visibleAssistantLanes(lanes: readonly AssistantLane[], collapsed: ReadonlySet<string>,
  exiting: ReadonlySet<string>, childrenOpen: boolean) {
  const hierarchy: VisibleAssistantLane[] = [];
  const ancestors = new Map<number, number>();
  const retained = new Map<number, number>();
  for (const lane of lanes) {
    const parent = lane.parentIndex;
    const groupParentIndex = parent === -1 ? -1 : parent === undefined ? undefined : ancestors.get(parent);
    const fading = exiting.has(lane.id);
    if (lane.state === 'failed' && !fading) {
      if (groupParentIndex !== undefined) ancestors.set(lane.index, groupParentIndex);
      continue;
    }
    const index = hierarchy.length;
    ancestors.set(lane.index, index);
    retained.set(lane.index, index);
    const groupParent = groupParentIndex === undefined ? undefined : hierarchy[groupParentIndex];
    if (groupParent) groupParent.childCount++;
    hierarchy.push({ ...lane, index, groupParentIndex, childCount: 0, exiting: fading,
      depth: groupParent ? groupParent.depth + 1 : groupParentIndex === -1 ? 1 : lane.depth,
      parentIndex: parent === -1 ? -1 : parent === undefined ? undefined : retained.get(parent),
    });
  }

  const rows: VisibleAssistantLane[] = [];
  const visible = new Map<number, number>([[-1, -1]]);
  if (childrenOpen) for (const lane of hierarchy) {
    const parent = lane.groupParentIndex;
    const groupParentIndex = parent === undefined ? undefined : visible.get(parent);
    if (parent !== undefined && (groupParentIndex === undefined || collapsed.has(hierarchy[parent]?.id ?? ''))) continue;
    const index = rows.length;
    visible.set(lane.index, index);
    rows.push({ ...lane, index, groupParentIndex,
      parentIndex: lane.parentIndex === undefined ? undefined : visible.get(lane.parentIndex) });
  }
  return { rows, total: hierarchy.length };
}

export interface PeerLink extends AssistantPeerEvent {
  sourceIndex?: number;
  targetIndex?: number;
}

export function branchPoints(
  rows: readonly AssistantLane[],
  field: 'createdAt' | 'collectedAt'
) {
  const points = new Map<string, { parent: number; at: number; count: number }>();
  for (const row of rows) {
    const at = row[field];
    const parent = row.parentIndex;
    if (parent === undefined || at === undefined) continue;
    const key = parent + ':' + at;
    const previous = points.get(key);
    if (previous) previous.count++;
    else points.set(key, { parent, at, count: 1 });
  }
  return [...points.values()];
}

export function timelinePeerLinks(rows: readonly AssistantLane[], hidden: readonly AssistantLane[] = []): PeerLink[] {
  const byId = new Map(rows.map((row) => [row.id, row.index]));
  const hiddenIds = new Set(hidden.map(row => row.id));
  const hiddenIdentities = new Set(hidden.map(row => row.assistantId ?? row.id));
  const byIdentity = new Map<string, number | undefined>();
  for (const row of rows) {
    const id = row.assistantId ?? row.id;
    byIdentity.set(id, byIdentity.has(id) ? undefined : row.index);
  }
  return rows
    .flatMap((row) =>
      (row.peerEvents ?? []).map((event) => ({
        ...event,
        sourceIndex: byId.get(event.sourceActivation),
        targetIndex: event.targetActivation
          ? byId.get(event.targetActivation)
          : byIdentity.get(event.to),
      }))
    )
    .filter(link => !hiddenIds.has(link.sourceActivation) && (link.targetActivation
      ? !hiddenIds.has(link.targetActivation) : byIdentity.has(link.to) || !hiddenIdentities.has(link.to)))
    .sort((a, b) => a.sequence - b.sequence);
}
