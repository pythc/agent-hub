interface ImageReplySource {
  id: string;
  role: string;
  runId: string;
  ticketId?: string;
  speaker?: { id: string; kind: string };
  recipient?: { id: string };
  imageShare?: string;
}

interface ImageReplyGroup<T> {
  key: string;
  message: T;
  shares?: T[];
}

function publicReply(message: ImageReplySource) {
  return message.role !== 'user' && !message.recipient && message.id.startsWith('reply:');
}

function sameTurn(a: ImageReplySource, b: ImageReplySource) {
  return a.runId === b.runId && a.ticketId === b.ticketId &&
    a.speaker?.id === b.speaker?.id && a.speaker?.kind === b.speaker?.kind &&
    a.recipient?.id === b.recipient?.id;
}

/** Group adjacent image shares into one reply surface while preserving their original records. */
export function imageReplyGroups<T extends ImageReplySource>(messages: readonly T[]) {
  const groups: ImageReplyGroup<T>[] = [];
  for (const message of messages) {
    const previous = groups.at(-1);
    const same = previous && sameTurn(previous.message, message);
    if (message.role !== 'user' && message.imageShare) {
      if (same && (previous.shares || publicReply(previous.message))) {
        (previous.shares ??= []).push(message);
      } else {
        groups.push({ key: message.id, message, shares: [message] });
      }
    } else if (same && previous.message.imageShare && publicReply(message)) {
      previous.message = message;
    } else {
      groups.push({ key: message.id, message });
    }
  }
  return groups;
}
