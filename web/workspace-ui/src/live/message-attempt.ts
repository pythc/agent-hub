import { WorkspaceRequestError } from './api.ts';

interface MessageFields {
  text: string;
  steering?: { runId: string; expectedTurnId: string };
  attachments: string[];
  skillId?: string;
  quote?: { messageId: string } | null;
  startPlan?: boolean;
  teamTemplate?: string;
}

export interface MessageAttempt {
  readonly conversationId: string;
  readonly clientMessageId: string;
  readonly planningId?: string;
  readonly fields: MessageFields;
  readonly route: '/messages' | '/steer';
  readonly body: object;
}

// Keep the destination and wire payload together. Even a subsequent planning
// question or a new steering turn must not change an explicit retransmission.
export function messageAttempt(conversationId: string, fields: MessageFields, planningId?: string,
  retry?: MessageAttempt, locale?: { locale: string; timeZone: string }): MessageAttempt {
  if (retry?.conversationId === conversationId && JSON.stringify(retry.fields) === JSON.stringify(fields)) return retry;
  fields = structuredClone(fields);
  const clientMessageId = crypto.randomUUID();
  const { steering } = fields;
  return {
    conversationId, fields, clientMessageId, planningId,
    route: steering ? '/steer' : '/messages',
    body: steering ? { ...steering, text: fields.text, clientMessageId }
      : { ...fields, clientMessageId, planningId, ...locale },
  };
}

export function hasMessageReceipt(attempt: MessageAttempt, view?: {
  conversation: { id: string };
  messages: ReadonlyArray<{ role: string; clientMessageId?: string }>;
}) {
  return view?.conversation.id === attempt.conversationId && view.messages.some(message =>
    message.role === 'user' && message.clientMessageId === attempt.clientMessageId);
}

export function uncertainDelivery(error: unknown) {
  return !(error instanceof WorkspaceRequestError && error.status >= 400 && error.status < 500 && error.status !== 408);
}
