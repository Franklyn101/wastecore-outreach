'use client';
import { useEffect, useState } from 'react';
import { onToast } from '../lib/toast';

export default function Toaster() {
  const [items, setItems] = useState([]);
  useEffect(() => onToast((t) => {
    setItems((x) => [...x, t]);
    setTimeout(() => setItems((x) => x.filter((i) => i.id !== t.id)), t.ms);
  }), []);
  const remove = (id) => setItems((x) => x.filter((i) => i.id !== id));
  return (
    <div className="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={'toast ' + t.type} role="status">
          <span>{t.message}</span>
          <button aria-label="Dismiss" onClick={() => remove(t.id)}>×</button>
        </div>
      ))}
    </div>
  );
}
