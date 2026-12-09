import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowUp, Lock, UsersRound } from 'lucide-react';
import { sendModifier, type SendShortcut } from '../../../chat/send-shortcut';
import type { RoppoRoomView } from '../live/contracts';
import { ChatMarkdown } from './preserved/ChatMarkdown';
import './RoppoRoomStage.css';

interface Props {
  view?: RoppoRoomView;
  error: string;
  loadingEarlier: boolean;
  sendShortcut: SendShortcut;
  onEarlier: () => Promise<void>;
  onSend: (text: string) => Promise<void>;
  onError: (error: unknown) => void;
}

export function RoppoRoomStage({ view, error, loadingEarlier, sendShortcut, onEarlier, onSend, onError }: Props) {
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const scroll = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const lastMessage = view?.messages.at(-1)?.id;
  useLayoutEffect(() => {
    const node = scroll.current;
    if (node && follow.current) node.scrollTop = node.scrollHeight;
  }, [lastMessage, view?.messages[0]?.id]);

  const submit = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    try {
      await onSend(text);
      follow.current = true;
      setDraft(value => value.trim() === text ? '' : value);
    } catch (error) { onError(error); }
    finally { setSending(false); }
  };

  if (!view) return <main className="roppo-room">{error || '正在读取会话…'}</main>;
  const { room, messages } = view;
  const Icon = room.kind === 'group' ? UsersRound : Lock;
  const names = new Map(room.members.map(member => [member.id, member.name]));
  return (
    <main className="roppo-room" aria-label={room.title}>
      <header className="roppo-room__header">
        <Icon size={19} aria-hidden="true" />
        <div>
          <h1>{room.title}</h1>
          <p>{room.members.map(member => (
            <span key={member.id} title={member.title}>{member.name}{member.unavailable ? '（不可用）' : ''}</span>
          ))}</p>
        </div>
      </header>
      {error && <div className="roppo-room__error" role="alert">{error}</div>}
      <div className="roppo-room__log clean-scroll" ref={scroll} onScroll={event => {
        const node = event.currentTarget;
        follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 36;
      }}>
        <div className="roppo-room__content">
          {view.before && <button className="roppo-room__earlier" disabled={loadingEarlier} type="button"
            onClick={() => {
              follow.current = false;
              void onEarlier();
            }}>更早消息</button>}
          {messages.map(message => {
            const pending = message.deliveries.filter(delivery => ['pending', 'running', 'background'].includes(delivery.state)).length;
            const failed = message.deliveries.filter(delivery => !['pending', 'running', 'background', 'done'].includes(delivery.state));
            return (
              <article key={message.id} className={'roppo-room__message' + (message.sender ? '' : ' is-user')}>
                <div className="roppo-room__author">{message.sender?.name ?? '你'}</div>
                {!!message.mentions.length && <div className="roppo-room__mentions">
                  {message.mentions.map(id => '@' + (names.get(id) ?? 'roppo')).join(' ')}
                </div>}
                <div className={'roppo-room__text' + (message.sender ? '' : ' user-bubble')}>
                  <ChatMarkdown text={message.text} />
                </div>
                {(pending > 0 || failed.length > 0) && <div className="roppo-room__status">
                  {pending > 0 && <span>{pending} 位成员待回复</span>}
                  {failed.length > 0 && <span>{failed.map(item => names.get(item.recipientId) ?? 'roppo').join('、')} 未完成</span>}
                </div>}
              </article>
            );
          })}
        </div>
      </div>
      {room.kind === 'group' && <form className="roppo-room__composer" onSubmit={event => {
        event.preventDefault();
        void submit();
      }}>
        <textarea aria-label="群聊消息" placeholder="向群内所有成员发送消息" rows={1} value={draft}
          onChange={event => setDraft(event.target.value)}
          onKeyDown={event => {
            const matches = sendShortcut === 'modifier-enter' ? event[sendModifier.eventKey] : !event.metaKey && !event.ctrlKey;
            if (event.key === 'Enter' && matches && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void submit();
            }
          }} />
        <button type="submit" aria-label="发送群聊消息" disabled={!draft.trim() || sending}><ArrowUp size={17} /></button>
      </form>}
    </main>
  );
}
