import type { PeerReceipt, PeerReceiptPage, StationDrafts } from './station';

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
  if (row.action === 'stop' && !row.runId) return false;
  return row.state === 'unknown' || row.state === 'rejected' ||
    (!!row.runId && !row.issue && row.state === (row.action === 'send' ? 'accepted' : 'stopped'));
}

export type ReceiptDirection = 'sent' | 'received';
export type ReceiptScope = { direction: ReceiptDirection; id?: string; operationId?: string };

// The same operation ID can appear under different pairings.
export const receiptKey = (row: PeerReceipt) => row.id + '/' + row.operationId;

export function validReceiptPage(page: PeerReceiptPage, scope: ReceiptScope, before?: number) {
  const { id, operationId } = scope;
  const next = page?.next;
  return Array.isArray(page?.receipts) && page.receipts.length <= 30 &&
    (next === undefined || (Number.isSafeInteger(next) && next > 0 && (!before || next < before) && page.receipts.length > 0)) &&
    page.receipts.every(row => typeof row?.id === 'string' && typeof row.operationId === 'string' &&
      validOperationId(row.id) && validOperationId(row.operationId) &&
      sameReceipt(row, id ?? row.id, operationId ?? row.operationId));
}

export function archiveRows(scope: ReceiptScope, sent: PeerReceipt[], pages: PeerReceipt[], checked: PeerReceipt[]) {
  const rows = new Map<string, PeerReceipt>();
  // The signed-in inventory includes all unknown outgoing operations. Keep
  // older reminders in view even when newer traffic fills the first page.
  if (scope.direction === 'sent' && !scope.operationId) {
    for (const row of sent) {
      if (row.state === 'unknown' && (!scope.id || scope.id === row.id)) rows.set(receiptKey(row), row);
    }
  }
  for (const row of [...pages, ...checked]) {
    if ((scope.id && scope.id !== row.id) || (scope.operationId && scope.operationId !== row.operationId)) continue;
    const key = receiptKey(row);
    const previous = rows.get(key);
    if (!previous || sameReceipt(row, row.id, row.operationId, previous)) rows.set(key, row);
  }
  return [...rows.values()];
}

export function offlineProblem(action: 'history' | 'import' | 'export', code: string) {
  if (code === 'peer_unavailable') return '缺少原配对信息，旧版记录可能无法离线核对。';
  if (code === 'peer_operation_conflict') return '回执与所选操作不匹配或已有其他结果，请核对操作 ID。';
  if (code === 'peer_unverified') return '无法确认回执来源，请从原接收设备重新复制。';
  if (code === 'peer_receipt_unknown') return action === 'export'
    ? '接收结果尚未确定，暂时无法生成回执码。' : '没有可核对的最终结果，请检查操作 ID。';
  if (action === 'import' && (code === 'peer_invalid' || code === 'validation_error'))
    return '回执码无效，请重新粘贴完整的回执码。';
  if (code === 'peer_account_required' || code === 'local_host_required') return '请在运行 Roppo 的电脑上登录个人账号。';
  if (code === 'peer_connection') return '无法联系本机 Roppo，请检查连接。';
  if (code === 'peer_unsupported') return '当前版本不支持离线核对，请更新 Roppo。';
  return action === 'history' ? '无法读取本机回执，请重试。' : '暂时无法核对，请刷新本机回执后重试。';
}
