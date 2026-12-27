import type {
  PeerConversation, PeerDevice, PeerGrant, PeerReceipt, PeerRunState, PeerScopes, PeerTranscript,
} from '../../../../src/roppo-peers/contract.ts';

export type {
  PeerCommand, PeerConversation, PeerDevice, PeerGrant, PeerInventory, PeerOffer, PeerReceipt, PeerReceiptPage, PeerRoute,
  PeerRunState, PeerScopes, PeerSnapshot, PeerTranscript,
} from '../../../../src/roppo-peers/contract.ts';

export type ReceiptTarget = Pick<PeerReceipt, 'id' | 'operationId'>;
export type StationTarget = { peer?: string; conversation?: string };
export type InFlight = Pick<PeerReceipt, 'operationId' | 'action' | 'runId'> & { ownText?: boolean; at?: number };
export type RemoteDraft = { text: string; pending?: InFlight; checked?: string | ReadonlySet<string> };
export type StationDrafts = Map<string, Map<string, RemoteDraft>>;
export const maxPeerText = 12_000;

export const peerStates = {
  invited: '等待配对', pending: '等待核对', active: '已配对', denied: '已拒绝',
  expired: '已过期', revoked: '已撤销', unavailable: '不可用',
} as const;

export const runStates: Record<PeerRunState, string> = {
  running: '执行中', queued: '排队中', paused: '已暂停', cancelled: '已停止',
  cancel_requested: '正在停止', blocked: '已阻塞', waiting: '等待中', completed: '已完成', failed: '执行失败',
};

export const receiptStates: Record<PeerReceipt['state'], string> = {
  accepted: '已接收', stopped: '已处理停止请求', unknown: '结果待核对', rejected: '已拒绝',
};

export function peerState(peer: PeerDevice | PeerGrant, now: number): PeerGrant['state'] {
  // A controller that went offline during confirmation must ask the target whether it accepted in time.
  if (peer.state === 'active' || (peer.state === 'pending' && !('conversations' in peer))) {
    return now >= peer.expiresAt ? 'expired' : peer.state;
  }
  if (peer.state === 'pending' || peer.state === 'invited') {
    return now >= Math.min(peer.connectBy, peer.expiresAt) ? 'expired' : peer.state;
  }
  return peer.state;
}

export function peerChatName(chat: PeerConversation) {
  return [chat.agentName, chat.title !== chat.agentName && chat.title].filter(Boolean).join(' · ') || chat.id;
}

export function matchesPeerChat(chat: PeerConversation, filter: string) {
  const query = filter.trim().toLowerCase();
  return peerChatName(chat).toLowerCase().includes(query) || chat.id.toLowerCase().includes(query);
}

export function peerScopes(scopes: PeerScopes, agent = scopes.agent) {
  return [
    !scopes.send && !scopes.stop && '只读', scopes.history ? '含历史消息' : '仅新消息',
    scopes.send && '发消息', scopes.workspace && '文件访问', scopes.stop && '停止任务',
    scopes.agent && agent && '允许助理访问',
  ].filter((v): v is string => typeof v === 'string');
}

export const peerCanStop = (state?: PeerRunState) =>
  !!state && ['running', 'queued', 'paused', 'blocked', 'waiting'].includes(state);

export function remoteControls(peer: PeerDevice, chat: PeerTranscript & { canSend?: boolean; sendIssue?: string }, now: number) {
  const state = chat.run?.state;
  const writable = peerState(peer, now) === 'active';
  // A send starts a new turn. No remote steering, enqueueing or approval overrides.
  const reason = !writable ? '授权已失效'
    : chat.conversation.executionMode !== 'direct' ? '团队会话不支持远程发送。'
    : !peer.scopes.send ? '当前授权不能发送消息'
    : chat.approval !== 'ask' ? '请先在远端切换为「请求批准」。'
    : chat.pending ? '请先在远端处理待确认事项。'
    // A terminal visible turn can still have queued or background work.
    // Older peers only expose the run state and pending count.
    : chat.sendIssue ? peerProblem(chat.sendIssue)
    : chat.canSend === false ? '远端暂时不能接收消息，请刷新后核对。'
    : state && !['completed', 'failed', 'cancelled'].includes(state) ? '本轮结束后可以发送消息。' : undefined;
  return { reason, canStop: writable && peer.scopes.stop && peerCanStop(state) };
}

export function restoreRemoteDraft(initial: RemoteDraft | undefined, receipts: PeerReceipt[], id: string, conversation: string): RemoteDraft {
  if (initial?.pending) return initial;
  const checked = checkedIds(initial);
  const unknown = receipts.find(row => !row.agent && row.id === id && row.conversation === conversation &&
    row.state === 'unknown' && !checked.has(row.operationId));
  if (!unknown) return initial ?? { text: '' };
  return { ...initial, text: initial?.text ?? '', pending: {
    operationId: unknown.operationId, action: unknown.action, ...(unknown.runId && { runId: unknown.runId }),
  } };
}

export function manualReceipt(result: PeerReceipt, id: string, conversation: string, operation: InFlight) {
  return result?.agent === false && result.id === id && result.operationId === operation.operationId &&
    result.conversation === conversation && result.action === operation.action &&
    (operation.action !== 'stop' || !operation.runId || operation.runId === result.runId);
}

// Only an authoritative, matching receipt may clear a reservation. Never accept an unknown state.
export function matchesOperation(result: PeerReceipt, id: string, conversation: string, operation: InFlight) {
  return manualReceipt(result, id, conversation, operation) &&
    (result.state === 'rejected' || (!!result.runId && !result.issue &&
      result.state === (operation.action === 'send' ? 'accepted' : 'stopped')));
}

function checkedIds(draft?: RemoteDraft) {
  return new Set(typeof draft?.checked === 'string' ? [draft.checked] : draft?.checked);
}

// An acknowledgement releases only its own composer reservation. Dismissing
// a reminder locally never changes the server's unknown receipt.
export function finishRemoteDraft(draft: RemoteDraft, operation: InFlight, discard: boolean): RemoteDraft {
  const checked = checkedIds(draft);
  checked.add(operation.operationId);
  return { text: discard && operation.ownText ? '' : draft.text, checked };
}

export function reconcileDraft(drafts: StationDrafts | undefined, receipt: PeerReceipt) {
  const chats = drafts?.get(receipt.id);
  const draft = chats?.get(receipt.conversation);
  if (chats && draft?.pending && matchesOperation(receipt, receipt.id, receipt.conversation, draft.pending)) {
    chats.set(receipt.conversation, finishRemoteDraft(draft, draft.pending, receipt.state === 'accepted'));
  }
}

export function canSendRemoteText(text: string) {
  const size = text.trim().length;
  return size > 0 && size <= maxPeerText;
}

export function peerMarker(fingerprint: string) {
  return fingerprint.replace(/[^A-Za-z0-9]/g, '').slice(-6);
}

// The newest page may contain an updated streaming message. Use its content and never bridge a missed interval.
export function appendNewer(older: PeerTranscript, latest: PeerTranscript): PeerTranscript {
  if (older.conversation.id !== latest.conversation.id || latest.before === undefined) return latest;
  const first = latest.messages.at(0)?.sequence;
  if (first === undefined || !older.messages.some(entry => entry.sequence === first)) return latest;
  return { ...latest, before: older.before, messages: [
    ...older.messages.filter(entry => entry.sequence < first), ...latest.messages,
  ] };
}

export function prependOlder(current: PeerTranscript, older: PeerTranscript, before: number): PeerTranscript {
  if (current.conversation.id !== older.conversation.id || current.before !== before) return current;
  const first = current.messages.at(0)?.sequence ?? Infinity;
  return { ...current, before: older.before, messages: [
    ...older.messages.filter(entry => entry.sequence < first), ...current.messages,
  ] };
}

const errors: Record<string, string> = {
  peer_network_disabled: '请在两台设备的「安全与边界」中开启「允许沙盒访问外网」。这也会影响其他任务。',
  peer_account_required: '请在运行 Roppo 的电脑上登录个人账号。',
  local_host_required: '请在运行 Roppo 的电脑上登录个人账号。',
  peer_invalid: '请检查配对码与输入内容。',
  validation_error: '请检查配对码与输入内容。',
  peer_unavailable: '连接不可用，请在设备连接中核对授权。',
  peer_expired: '配对码或授权已过期，请重新配对。',
  peer_revoked: '远端已撤销授权，请重新配对。',
  peer_denied: '对方已拒绝本次配对。',
  peer_route_changed: '连接配置已更改，请重新配对。',
  peer_device_unavailable: '请检查 SSH 设备授权和主机指纹，或核对本机转发端口。',
  peer_not_sent: '连接在发送前中断。本次操作未发出。',
  peer_offline: '无法连接远端。任务可能仍在运行，请检查设备和连接。',
  peer_unverified: '无法核对设备身份，请确认目标与配对码一致。',
  peer_already_paired: '配对码已使用，请查看设备列表。',
  peer_not_ready: '等待远端确认配对。',
  peer_scope: '当前授权不允许此操作。',
  peer_conversation_unavailable: '远程会话已不可用，请刷新会话列表。',
  peer_approval_required: '请先在远端切换为「请求批准」。',
  peer_input_pending: '请先在远端处理待确认事项。',
  peer_run_changed: '远端任务已变化，请刷新后核对。',
  peer_operation_conflict: '操作记录不匹配，请核对远端的实际结果。',
  peer_receipt_unknown: '暂时无法确认结果，请先核对远端记录。',
  peer_send_failed: '消息未被远端接收，请检查会话状态。',
  peer_busy: '远端忙碌或已暂停，请稍后刷新。',
  peer_unsupported: '当前版本不支持远程 Roppo，请更新后重试。',
  peer_connection: '无法联系本机 Roppo，请检查连接。',
};
export const peerProblem = (code: string) => Object.hasOwn(errors, code)
  ? errors[code]! : '操作未完成，请刷新后核对。';
