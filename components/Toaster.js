'use client';
import { useEffect, useRef, useState } from 'react';
import { onToast } from '../lib/toast';

export default function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => onToast((t) => {
    setItems((x) => [...x, t]);
    if (t.ms) setTimeout(() => setItems((x) => x.filter((i) => i.id !== t.id)), t.ms); // interactive toasts (ms null) stay until answered
  }), []);
  const remove = (id) => setItems((x) => x.filter((i) => i.id !== id));

  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (t.action ? (
        <InteractiveToast key={t.id} t={t} done={() => remove(t.id)} />
      ) : (
        <div key={t.id} className={'toast ' + t.type} role="status">
          <span>{t.message}</span>
          <button aria-label="Dismiss" onClick={() => remove(t.id)}>×</button>
        </div>
      )))}
    </div>
  );
}

function InteractiveToast({ t, done }) {
  const { action } = t;
  const isPrompt = action.kind === 'prompt';
  const [val, setVal] = useState(action.defaultValue || '');
  const inputRef = useRef(null);
  useEffect(() => { if (isPrompt && inputRef.current) inputRef.current.focus(); }, [isPrompt]);

  const answer = (result) => { done(); action.resolve(result); };
  const confirm = () => answer(isPrompt ? val : true);
  const cancel = () => answer(isPrompt ? null : false);

  return (
    <div className={'toast confirm' + (action.danger ? ' danger' : '')} role="alertdialog" aria-label={t.message}>
      <div className="toast-msg">{t.message}</div>
      {isPrompt && (
        <input
          ref={inputRef} className="toast-input" value={val}
          placeholder={action.placeholder} onChange={(e) => setVal(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') confirm(); if (e.key === 'Escape') cancel(); }}
        />
      )}
      <div className="toast-actions">
        <button className="btn btn-ghost btn-sm" onClick={cancel}>{action.cancelLabel}</button>
        <button className={'btn btn-sm ' + (action.danger ? 'btn-danger' : 'btn-primary')} onClick={confirm} disabled={isPrompt && !val.trim()}>{action.confirmLabel}</button>
      </div>
    </div>
  );
}
