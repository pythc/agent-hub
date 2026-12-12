import { WorkspaceRequestError } from './api.ts';

export interface MessageAttempt {
  conversationId: string;
  draft: string;
  clientMessageId: string;
  planningId?: string;
}

// Only an unacknowledged, untouched draft can retry. The live plan may already
// have advanced if the first request was accepted before its response was lost.
export function messageAttempt(conversationId: string, fields: object, planningId?: string, retry?: MessageAttempt): MessageAttempt {
  const draft = JSON.stringify(fields);
  if (retry?.conversationId === conversationId && retry.draft === draft) return retry;
  return { conversationId, draft, clientMessageId: crypto.randomUUID(), planningId };
}

export function uncertainDelivery(error: unknown) {
  return !(error instanceof WorkspaceRequestError && error.status >= 400 && error.status < 500 && error.status !== 408);
}
