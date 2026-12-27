import type { PeerReceipt, StationDrafts } from './station';

export const validOperationId = (id: string) =>
  id === '00000000-0000-0000-0000-000000000000' || id === 'ffffffff-ffff-ffff-ffff-ffffffffffff' ||
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);

// Receipts are owned by the grant, including when the command originated
// from an assistant. Never use a different device's recent operation as a hint.
export function deviceReceipts(receipts: PeerReceipt[], id: string, drafts?: StationDrafts) {
  const rows = new Map(receipts.filter(row => row.id === id).map(row => [row.operationId, row]));
  // The browser may lose the acknowledgement before the host even reserves
  // the operation. Keep that ID available without persisting its message.
  for (const [conversation, draft] of drafts?.get(id) ?? []) {
    const op = draft.pending;
    if (!op || rows.has(op.operationId) || op.at === undefined) continue;
    rows.set(op.operationId, { id, conversation, operationId: op.operationId, action: op.action,
      runId: op.runId, agent: false, at: op.at, state: 'unknown' });
  }
  return [...rows.values()].sort((a, b) => Number(needsCheck(b, drafts)) - Number(needsCheck(a, drafts)) || b.at - a.at);
}

export function needsCheck(row: PeerReceipt, drafts?: StationDrafts) {
  return row.state === 'unknown' || (!row.agent &&
    drafts?.get(row.id)?.get(row.conversation)?.pending?.operationId === row.operationId);
}

// Only a controller can query an outgoing operation. It gets its own
// signed-in host's receipt, never a raw command or a foreign transcript.
export function sameReceipt(row: PeerReceipt, id: string, operationId: string, expected?: PeerReceipt) {
  if (row?.id !== id || row.operationId !== operationId || typeof row.agent !== 'boolean' ||
    typeof row.conversation !== 'string' || !row.conversation || !Number.isSafeInteger(row.at) || row.at < 0 || row.at > 8_640_000_000_000_000 ||
    (row.action !== 'send' && row.action !== 'stop')) return false;
  if (expected && (expected.id !== id || expected.operationId !== operationId ||
    row.conversation !== expected.conversation || row.agent !== expected.agent || row.action !== expected.action ||
    (expected.runId && expected.runId !== row.runId) ||
    (expected.state !== 'unknown' && expected.state !== row.state))) return false;
  return row.state === 'unknown' || row.state === 'rejected' ||
    row.state === (row.action === 'send' ? 'accepted' : 'stopped');
}
