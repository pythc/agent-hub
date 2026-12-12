import { useId, useLayoutEffect, useRef, useState } from 'react';
import './roppo-room-title.css';

export function RoppoRoomTitle({ title, onRename }: {
  title: string;
  onRename?: (name: string) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const restoreFocus = useRef(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const errorId = useId();
  const editing = draft !== null;

  useLayoutEffect(() => {
    if (editing) {
      input.current?.focus();
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      button.current?.focus({ preventScroll: true });
    }
  }, [editing]);

  const close = () => {
    restoreFocus.current = document.activeElement === input.current;
    setError('');
    setDraft(null);
  };

  const save = async () => {
    if (draft === null || !onRename || saving.current) return;
    const name = draft.trim();
    if (name === title) { close(); return; }
    if (!name) { setError('请输入群名。'); return; }
    saving.current = true;
    setError('');
    setPending(true);
    try {
      await onRename(name);
      close();
    } catch (error) {
      setError(error instanceof Error ? error.message : '无法保存群名，请重试。');
    } finally {
      saving.current = false;
      setPending(false);
    }
  };

  if (!onRename) return <h1 className="roppo-room-title"><span className="roppo-room-title__text">{title}</span></h1>;

  if (!editing) return (
    <button ref={button} type="button" className="roppo-room-title" title="修改群名" onClick={() => setDraft(title)}>
      <span className="roppo-room-title__text">{title}</span>
    </button>
  );

  return (
    <form className="roppo-room-title" aria-busy={pending} onSubmit={event => {
      event.preventDefault();
      void save();
    }}>
      <span className="roppo-room-title__text roppo-room-title__measure" aria-hidden="true">{draft || title}</span>
      <input ref={input} className="roppo-room-title__input" aria-label="群名" type="text" maxLength={80}
        readOnly={pending} value={draft} aria-invalid={!!error} aria-describedby={error ? errorId : undefined}
        onBlur={() => void save()}
        onChange={event => { setDraft(event.target.value); setError(''); }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === 'Escape' && !saving.current) {
            event.preventDefault();
            close();
          }
        }} />
      {error && <span className="roppo-room-title__error" id={errorId} role="alert">{error}</span>}
    </form>
  );
}
