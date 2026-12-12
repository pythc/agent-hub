import { useRef, useState } from 'react';
import type { RoomCard, RoomPost } from '../live/contracts';

export function RoomQuestion({ card, id, name, onSend, onError }: {
  card: RoomCard; id: string; name: string;
  onSend: (input: RoomPost) => Promise<void>; onError: (e: unknown) => void;
}) {
  const [values, setValues] = useState(() => card.fields.map(() => ''));
  const [sent, setSent] = useState(false);
  const sending = useRef(false);
  if (card.answeredBy || sent) return <div className="room-answered">已回复 {name}</div>;
  return <form className="room-question" onSubmit={async e => {
    e.preventDefault();
    if (sending.current) return;
    sending.current = true;
    try { await onSend({ text: '', replyTo: id, answers: values }); setSent(true); }
    catch (error) { onError(error); } finally { sending.current = false; }
  }}>
    {card.fields.map((field, i) => {
      const edit = (value: string) => setValues(prev => prev.map((v, j) => i === j ? value : v));
      return <fieldset key={i}>
        {card.kind === 'form' && <legend>{field.label}{field.required === false ? '（选填）' : ''}</legend>}
        {field.options ? field.options.map((value, n) => <button type="button" key={n} aria-pressed={values[i] === value}
          onClick={() => edit(values[i] === value ? '' : value)}>{value}</button>) :
          <input aria-label={field.label} placeholder="输入回答" value={values[i]} required={field.required !== false}
            maxLength={2000} onChange={e => edit(e.target.value)} />}
      </fieldset>;
    })}
    <footer><small>仅由 {name} 接收，勿填密码或验证码</small>
      <button className="room-submit" disabled={card.fields.some((field, i) => field.required !== false && !values[i]?.trim())}>
        {card.kind === 'form' ? '提交表单' : '提交回答'}
      </button>
    </footer>
  </form>;
}
