// Client-side fetch helper: JSON in/out, redirect to /login on 401.
export async function api(url, opts = {}) {
  const r = await fetch(url, { headers: { 'Content-Type': 'application/json' }, ...opts });
  if (r.status === 401) { if (typeof window !== 'undefined') window.location.href = '/login'; throw new Error('Please log in'); }
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(d.error || r.status);
  return d;
}

// Format a UTC timestamp from SQLite into the viewer's local short form.
export const when = d => d
  ? new Date(d.replace(' ', 'T') + 'Z').toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : '';
