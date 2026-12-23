'use client';
import { useEffect, useRef, useState } from 'react';
import TopBar from '../../components/TopBar';
import Icon from '../../components/Icon';
import { api } from '../../lib/api';

const CATS = {
  hotel: 'Hotel', restaurant: 'Restaurant / bar', event_centre: 'Event centre', government: 'Government',
  school: 'School', health: 'Hospital / clinic', office: 'Office / bank', retail: 'Shop / supermarket',
  small_business: 'Small business', religious: 'Church / mosque', estate: 'Estate / apartments',
};
const remembered = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };

export default function AddPage() {
  const [loc, setLoc] = useState({ states: [], default: '' });
  const [category, setCategory] = useState('small_business');
  const [form, setForm] = useState({ name: '', phone: '', email: '', state: '', city: '', address: '', notes: '' });
  const [msg, setMsg] = useState({ text: '', cls: '' });
  const nameRef = useRef(null);

  useEffect(() => {
    api('/api/locations').then((d) => {
      setLoc(d);
      setForm((f) => ({
        ...f,
        state: remembered('wc_last_state') || d.default || 'Bayelsa',
        city: remembered('wc_last_city'),
        address: remembered('wc_last_address'),
      }));
    }).catch(() => {});
  }, []);

  const cities = loc.states.find((s) => s.name === form.state)?.cities || [];
  const set = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  async function submit(e) {
    e.preventDefault();
    setMsg({ text: 'Saving…', cls: '' });
    try {
      const d = await api('/api/businesses', { method: 'POST', body: JSON.stringify({ ...form, category }) });
      try {
        localStorage.setItem('wc_last_address', form.address || '');
        localStorage.setItem('wc_last_state', form.state || '');
        localStorage.setItem('wc_last_city', form.city || '');
      } catch {}
      setMsg({ text: `${d.inserted ? 'Saved' : 'Updated existing'} ✓  ·  ${d.added_today} added today`, cls: 'ok' });
      setForm((f) => ({ ...f, name: '', phone: '', email: '', notes: '' }));
      nameRef.current?.focus();
    } catch (err) { setMsg({ text: err.message, cls: 'err' }); }
  }

  return (
    <>
      <TopBar active="add" />
      <main className="wrap" style={{ maxWidth: 560, padding: '24px' }}>
        <h2 style={{ marginBottom: 4, display: "flex", alignItems: "center", gap: 8 }}><Icon name="plus" size={20} /> Quick add</h2>
        <p className="muted" style={{ marginTop: 0 }}>Add a business you found on the ground — handy on your phone.</p>
        <form onSubmit={submit} autoComplete="off">
          <label className="field">Business name *</label>
          <input ref={nameRef} required placeholder="e.g. Royal Gate Hotel" value={form.name} onChange={set('name')} style={{ width: '100%' }} />

          <label className="field">Type</label>
          <div className="chips">
            {Object.entries(CATS).map(([k, v]) => (
              <label key={k} style={{ cursor: 'pointer', background: category === k ? 'var(--yellow)' : 'var(--ink-3)', color: category === k ? 'var(--ink)' : 'var(--silver)', borderColor: category === k ? 'var(--yellow)' : 'var(--line)', fontWeight: category === k ? 600 : 400 }} onClick={() => setCategory(k)}>
                {v}
              </label>
            ))}
          </div>

          <label className="field">Phone (from signboard)</label>
          <input type="tel" inputMode="tel" placeholder="0803 123 4567" value={form.phone} onChange={set('phone')} style={{ width: '100%' }} />

          <label className="field">Email</label>
          <input type="email" inputMode="email" placeholder="optional" value={form.email} onChange={set('email')} style={{ width: '100%' }} />

          <label className="field">State</label>
          <select value={form.state} onChange={(e) => setForm({ ...form, state: e.target.value, city: '' })} style={{ width: '100%' }}>
            {loc.states.map((s) => <option key={s.name}>{s.name}</option>)}
          </select>

          <label className="field">City / town</label>
          <input list="cities" placeholder="e.g. Yenagoa" value={form.city} onChange={set('city')} style={{ width: '100%' }} />
          <datalist id="cities">{cities.map((c) => <option key={c} value={c} />)}</datalist>

          <label className="field">Street / area</label>
          <input placeholder="e.g. Mbiama-Yenagoa Rd, Kpansia" value={form.address} onChange={set('address')} style={{ width: '100%' }} />

          <label className="field">Notes</label>
          <input placeholder="e.g. spoke to manager, big bins outside" value={form.notes} onChange={set('notes')} style={{ width: '100%' }} />

          <button className="btn btn-primary" style={{ width: '100%', marginTop: 18, justifyContent: 'center', padding: '13px' }} type="submit">Save business</button>
          <div className={'msg ' + msg.cls} style={{ textAlign: 'center', marginTop: 12, minHeight: 22, fontWeight: 600 }}>{msg.text}</div>
        </form>
      </main>
    </>
  );
}
