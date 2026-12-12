import { useEffect, useRef, useState } from 'react';
import { Check, Search, UsersRound, X } from 'lucide-react';
import { chat, command, request } from '../live/api';
import type { RoppoRoom } from '../live/contracts';
import './roppo-groups.css';

type Contact = { id: string; name: string; model?: string; unavailable?: boolean };
const route = chat + '/roppos';
export function RoomMembers({ room, onClose, onSaved }: {
  room?: RoppoRoom; onClose: () => void; onSaved: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [contacts, setContacts] = useState<Contact[]>();
  const [selected, setSelected] = useState(room?.members.map(member => member.id) ?? []);
  const [filter, setFilter] = useState('');
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const attempt = useRef<{ fingerprint: string; id: string }>();
  useEffect(() => {
    const modal = dialog.current!;
    modal.showModal();
    const controller = new AbortController();
    request<Contact[]>(route + '/contacts', { signal: controller.signal }).then(rows => {
      const missing = room?.members.filter(m => !rows.some(c => c.id === m.id)) ?? [];
      setContacts([...missing.map(m => ({ ...m, unavailable: true })), ...rows]);
    }).catch(e => { if (!controller.signal.aborted) setError(e.message); });
    return () => { controller.abort(); modal.close(); };
  }, [room]);

  const submit = async () => {
    if (saving || !selected.length) return;
    const fingerprint = JSON.stringify([name, selected]);
    if (attempt.current?.fingerprint !== fingerprint)
      attempt.current = { fingerprint, id: crypto.randomUUID() };
    setSaving(true);
    try {
      const saved = room
        ? await command<RoppoRoom>(route + '/' + room.id + '/members',
          { members: selected, previous: room.members.map(m => m.id) }, 'PATCH')
        : await command<RoppoRoom>(route, { name: name.trim(), members: selected, clientMessageId: attempt.current.id });
      onSaved(saved.id);
    } catch (e) { setError((e as Error).message); setSaving(false); }
  };
  const shown = contacts?.filter(item => [item.name, item.model, item.id].join(' ').toLowerCase().includes(filter.toLowerCase()));
  return <dialog ref={dialog} className="room-members" aria-label={room ? '管理群成员' : '新建群聊'}
    onCancel={e => { e.preventDefault(); if (!saving) onClose(); }}>
    <form onSubmit={e => { e.preventDefault(); void submit(); }}>
      <header><UsersRound size={18} /><strong>{room ? '管理群成员' : '新建群聊'}</strong>
        <button type="button" aria-label="关闭" disabled={saving} onClick={onClose}><X size={17} /></button>
      </header>
      {!room && <input autoFocus required aria-label="群名" placeholder="群名" value={name} maxLength={80}
        onChange={e => setName(e.target.value)} />}
      <div className="room-search"><Search size={15} /><input value={filter} placeholder="搜索助理或模型"
        aria-label="搜索助理或模型" onChange={e => setFilter(e.target.value)} /></div>
      <div className="room-roster">
        {shown?.map(item => {
          const checked = selected.includes(item.id);
          return <label key={item.id} data-checked={checked}>
            <input type="checkbox" checked={checked} disabled={saving || !checked && (item.unavailable || selected.length >= 32)}
              onChange={() => setSelected(checked ? selected.filter(id => id !== item.id) : [...selected, item.id])} />
            <span><b>{item.name}</b><small>{item.unavailable ? '已不可用，请移除' : item.model} · {item.id.slice(0, 6)}</small></span>
            {checked && <Check size={16} />}
          </label>;
        })}
        {!shown?.length && !error && <p>{!contacts ? '读取中…' : filter ? '没有匹配的助理' : '先新建一位助理，再邀请进群。'}</p>}
      </div>
      <p>助理可沿用各自的记忆。群内发言对成员可见，@ 只决定由谁回复。</p>
      {error && <p role="alert">{error}</p>}
      <footer><span>已选 {selected.length} / 32</span><button className="room-submit" type="submit"
        disabled={saving || !contacts || !selected.length || !room && !name.trim() || contacts.some(c => c.unavailable && selected.includes(c.id))}>
        {saving ? '保存中…' : room ? '保存成员' : '创建群聊'}
      </button></footer>
    </form>
  </dialog>;
}
