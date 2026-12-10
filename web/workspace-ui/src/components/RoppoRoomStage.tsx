import { useMemo, useRef, useState } from 'react';
import type { SendShortcut } from '../../../chat/send-shortcut';
import type { BotProfile, ChatMessageItem } from '../data/bots';
import type { RoppoRoom, RoppoRoomView } from '../live/contracts';
import { ChatComposerInput, ChatComposerSend, isComposerSend } from './ChatComposer';
import { ConversationStage } from './ConversationStage';
import { RoppoRoomTitle } from './RoppoRoomTitle';
import { ClosePrivateChat, PrivateChatTime, PrivateChatTitle } from './RoppoPrivateChat';

interface Props {
  summary?: RoppoRoom;
  view?: RoppoRoomView;
  bots: BotProfile[];
  error: string;
  loadingEarlier: boolean;
  privateChat?: { conversationId: string; onClose: () => void };
  sendShortcut: SendShortcut;
  onEarlier: () => Promise<void>;
  onSend: (text: string) => Promise<void>;
  onRename: (name: string) => Promise<void>;
  onError: (error: unknown) => void;
}

const activeDeliveries = new Set(['pending', 'running', 'background']);

export function RoppoRoomStage({
  summary, view, bots, error, loadingEarlier, sendShortcut, privateChat, onEarlier, onSend, onRename, onError,
}: Props) {
  const room = view?.room ?? summary;
  const title = room?.title ?? 'Roppo 会话';
  const isGroup = room?.kind === 'group';
  const firstMessageAt = view?.messages[0]?.createdAt;
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const sendingNow = useRef(false);
  const canSend = !!view && !sending && !!draft.trim();
  const messages = useMemo<ChatMessageItem[]>(() => {
    if (!view) return [];
    const variants = new Map(bots.map(bot => [bot.id, bot.variant]));
    const names = new Map(view.room.members.map(member => [member.id, member.name]));
    return view.messages.map(message => {
      const pending = message.deliveries.filter(delivery => activeDeliveries.has(delivery.state)).length;
      const incomplete = message.deliveries.filter(delivery => delivery.state !== 'done' && !activeDeliveries.has(delivery.state))
        .map(delivery => names.get(delivery.recipientId) ?? 'roppo');
      return {
        id: message.id,
        role: message.sender ? 'bot' : 'user',
        text: message.text,
        senderName: message.sender?.name,
        senderVariant: message.sender ? variants.get(message.sender.id) : undefined,
        mentions: message.mentions.map(id => '@' + (names.get(id) ?? 'roppo')),
        ...(pending > 0 || incomplete.length > 0 ? { deliveryStatus: { pending, incomplete } } : {}),
      };
    });
  }, [view?.messages, view?.room.members, bots]);

  const submit = async () => {
    if (!canSend || sendingNow.current) return;
    const text = draft.trim();
    sendingNow.current = true;
    setSending(true);
    try {
      await onSend(text);
      setDraft(value => value.trim() === text ? '' : value);
    } catch (error) {
      onError(error);
    } finally {
      sendingNow.current = false;
      setSending(false);
    }
  };

  const composer = isGroup && (
    <div className="chat-composer">
      <div className="chat-composer-frame">
        <ChatComposerInput aria-label="群聊消息" placeholder={`给 ${title} 发消息`} value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            if (!isComposerSend(event, sendShortcut)) return;
            event.preventDefault();
            void submit();
          }} />
        <div className="chat-composer-toolbar">
          <ChatComposerSend disabled={!canSend} shortcut={sendShortcut} onSend={() => void submit()} />
        </div>
      </div>
    </div>
  );

  return (
    <ConversationStage
      id={room?.id ?? ''}
      title={title}
      compactHeader
      header={privateChat ? <PrivateChatTitle room={room} conversationId={privateChat.conversationId} bots={bots} />
        : <RoppoRoomTitle title={title} onRename={isGroup ? onRename : undefined} />}
      messages={messages}
      leading={privateChat && firstMessageAt !== undefined ? <PrivateChatTime at={firstMessageAt} /> : undefined}
      empty={<div className="conversation-stage__empty">
        <p className="conversation-stage__notice" role={error ? 'alert' : 'status'}>
          {error || (view ? '暂无消息' : '正在读取会话…')}
        </p>
      </div>}
      error={error}
      history={{ canLoad: !!view?.before, loading: loadingEarlier, load: onEarlier, showButton: true }}
      composer={privateChat ? <ClosePrivateChat onClose={privateChat.onClose} /> : composer}
    />
  );
}
