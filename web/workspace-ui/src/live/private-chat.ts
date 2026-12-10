import type { BotProfile, ChatMessageItem } from '../data/bots';
import type { RoppoRoom } from './contracts';

export function withPrivateChatNotices(messages: ChatMessageItem[], rooms: RoppoRoom[], conversationId: string, bots: BotProfile[]) {
  const names = new Map(bots.map(bot => [bot.id, bot.displayTitle || bot.name]));
  const notices = rooms.flatMap(room => {
    const activity = room.privateNotice;
    if (room.kind !== 'private' || !activity || !room.members.some(member => member.id === conversationId)) return [];
    const peer = room.members.find(member => member.id !== conversationId);
    if (!peer) return [];
    return [{
      id: 'roppo-private:' + room.id,
      role: 'bot',
      privateChat: {
        roomId: room.id, peerId: peer.id, peerName: names.get(peer.id) || peer.title || peer.name,
        outgoing: activity.senderId === conversationId, createdAt: activity.createdAt,
      },
    } satisfies ChatMessageItem];
  }).sort((a, b) => a.privateChat.createdAt - b.privateChat.createdAt || a.id.localeCompare(b.id));
  if (!notices.length) return messages;

  const result: ChatMessageItem[] = [];
  let next = 0;
  for (const message of messages) {
    if (message.createdAt !== undefined) {
      while (next < notices.length && notices[next].privateChat.createdAt < message.createdAt) result.push(notices[next++]);
    }
    result.push(message);
  }
  return result.concat(notices.slice(next));
}
