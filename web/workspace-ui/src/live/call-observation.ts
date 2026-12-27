import type { CallDetail } from '../../../../src/chat-insight-contract.ts';
import { internalChatTools } from '../../../../src/chat-visible-tools.ts';

export type ObservedCall = Pick<CallDetail, 'id' | 'name' | 'runId' | 'state' | 'permission' | 'nativeBatch'> & {
  kind: string;
  webBatch?: { items: Array<{ status: 'completed' | 'failed' | 'skipped' }> };
};

export function receiptMetadata(call: Pick<ObservedCall, 'kind' | 'name' | 'webBatch'>): Pick<CallDetail, 'nativeBatch' | 'reported'> {
  if (call.webBatch) {
    const nativeBatch = { completed: 0, failed: 0, skipped: 0 };
    for (const item of call.webBatch.items) nativeBatch[item.status]++;
    return { nativeBatch };
  }
  return call.kind === 'tool' && call.name.startsWith('opencode/') ? { reported: true } : {};
}
export const visibleCall = (call: { kind?: string; name: string; id: string }) =>
  call.kind === 'tool' && !internalChatTools.has(call.name) && !call.id.startsWith('capture:');
