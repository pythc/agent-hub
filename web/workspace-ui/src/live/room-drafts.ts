type Room = {
  id: string;
  kind: 'group' | 'private';
  memberRevision?: string;
  members: { id: string; unavailable: boolean }[];
};
type Message = { id: string; sequence: number; createdAt: number; sender?: { id: string }; card?: unknown };
export type DraftQuote = Pick<Message, 'id' | 'sequence' | 'createdAt'> & { senderId: string };

export interface RoomDraft {
  text: string;
  picked: string[];
  privateReply: boolean;
  quote?: DraftQuote;
  files: string[];
  memberRevision?: string;
  pending: boolean;
}
const empty: RoomDraft = { text: '', picked: [], privateReply: false, files: [], pending: false };
type Change = Partial<Omit<RoomDraft, 'pending'>>;

export function matchesQuote(quote: DraftQuote, message: Message) {
  return message.id === quote.id && message.sender?.id === quote.senderId && !message.card &&
    message.sequence === quote.sequence && message.createdAt === quote.createdAt;
}

export function checkDraft(room: Room, draft: RoomDraft, files?: { id: string }[]) {
  const missing = (id: string) => !room.members.some(m => m.id === id && !m.unavailable);
  return {
    stale: draft !== empty && draft.memberRevision !== room.memberRevision,
    invalidRecipient: draft.picked.some(id => id !== 'everyone' && missing(id)),
    invalidSender: !!draft.quote && missing(draft.quote.senderId),
    privateTarget: !!draft.quote || (draft.picked.length === 1 && draft.picked[0] !== 'everyone'),
    changedFiles: !!files && (files.length !== draft.files.length || files.some(f => !draft.files.includes(f.id))),
  };
}

// Owned by the workspace, never persisted. Only references to attachments and
// quotes survive navigation. Their contents must come from an authorized read.
export class RoomDrafts {
  private entries = new Map<string, RoomDraft>();
  private listeners = new Set<() => void>();

  subscribe = (notify: () => void) => {
    this.listeners.add(notify);
    return () => { this.listeners.delete(notify); };
  };
  read(id: string) { return this.entries.get(id) ?? empty; }
  ids() { return this.entries.keys(); }

  private write(id: string, draft: RoomDraft) {
    if (draft.pending || draft.text || draft.picked.length || draft.privateReply || draft.quote || draft.files.length)
      this.entries.set(id, draft);
    else if (!this.entries.delete(id)) return;
    for (const notify of this.listeners) notify();
  }
  forget(id: string) { this.write(id, empty); }
  retain(valid: ReadonlySet<string>, observed: Iterable<string> = this.ids()) {
    for (const id of observed) if (!valid.has(id)) this.forget(id);
  }

  edit(room: Room, change: Change) {
    const draft = this.read(room.id);
    if (room.kind !== 'group' || draft.pending) return;
    this.write(room.id, { ...draft, ...(draft === empty && { memberRevision: room.memberRevision }), ...change });
  }
  reply(room: Room, message: Message) {
    const { id, sequence, createdAt, sender } = message;
    if (!sender || message.card || !room.members.some(m => m.id === sender.id && !m.unavailable)) return;
    this.edit(room, { quote: { id, sequence, createdAt, senderId: sender.id }, picked: [] });
  }

  // Keep one operation in flight per room, even across unmounts. A deleted
  // room or cleared cache must never be resurrected by a late response.
  async run(room: Room, before: RoomDraft, work: () => Promise<Change | 'sent'>) {
    if (room.kind !== 'group' || before.pending || this.read(room.id) !== before) return;
    const busy = { ...before, ...(before === empty && { memberRevision: room.memberRevision }), pending: true };
    this.write(room.id, busy);
    let next = before;
    try {
      const result = await work();
      next = result === 'sent' ? empty : { ...busy, ...result, pending: false };
    } finally {
      if (this.read(room.id) === busy) this.write(room.id, next);
    }
  }
}
