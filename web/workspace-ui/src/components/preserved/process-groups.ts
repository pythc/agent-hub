import type { PreservedProcessEntry } from './ThinkingActivityCard';

export type ProcessToolEntry = Extract<PreservedProcessEntry, { kind: 'tool' }>;

export interface ProcessToolGroup {
  key: string;
  kind: 'tools';
  primary: ProcessToolEntry;
  secondary: ProcessToolEntry[];
  closedBy?: string;
}

type ProcessItem = Exclude<PreservedProcessEntry, ProcessToolEntry> | ProcessToolGroup;

export function groupProcessEntries(entries: readonly PreservedProcessEntry[]): ProcessItem[] {
  const items: ProcessItem[] = [];
  let phase: ProcessToolGroup[] | undefined;
  let group: ProcessToolGroup | undefined;

  for (const entry of entries) {
    if (entry.kind === 'commentary') {
      for (const previous of phase ?? []) previous.closedBy = entry.key;
      phase = [];
    }
    if (entry.kind !== 'tool') {
      items.push(entry);
      group = undefined;
      continue;
    }

    if (group && entry.call.kind !== 'status') {
      group.secondary.push(entry);
      continue;
    }

    const next: ProcessToolGroup = { key: entry.key, kind: 'tools', primary: entry, secondary: [] };
    items.push(next);
    group = undefined;
    if (phase && entry.call.kind !== 'status') {
      group = next;
      phase.push(next);
    }
  }
  return items;
}
