// Tiny toast pub/sub. Call toast(...)/toast.error(...)/toast.success(...) from
// anywhere; <Toaster/> (mounted in the root layout) renders them.
const listeners = new Set();
let counter = 0;

function emit(message, type, ms) {
  const t = { id: ++counter, message: String(message), type, ms };
  listeners.forEach(fn => fn(t));
  return t.id;
}
export function toast(message, ms = 4000) { return emit(message, 'info', ms); }
toast.error = (message, ms = 6000) => emit(message, 'error', ms);
toast.success = (message, ms = 3500) => emit(message, 'success', ms);
export function onToast(fn) { listeners.add(fn); return () => listeners.delete(fn); }
