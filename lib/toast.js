// Tiny toast pub/sub. Call toast(...)/toast.error(...)/toast.success(...) for
// transient messages, or await toast.confirm(...)/toast.prompt(...) for an
// interactive toast that resolves when the user answers. <Toaster/> (mounted in
// the root layout) renders them.
const listeners = new Set();
let counter = 0;

function emit(message, type, ms, action) {
  const t = { id: ++counter, message: String(message), type, ms, action };
  listeners.forEach((fn) => fn(t));
  return t.id;
}
export function toast(message, ms = 4000) { return emit(message, 'info', ms); }
toast.error = (message, ms = 6000) => emit(message, 'error', ms);
toast.success = (message, ms = 3500) => emit(message, 'success', ms);

// Interactive: resolves true/false. opts: string | {message, confirmLabel, cancelLabel, danger}
toast.confirm = (opts) => new Promise((resolve) => {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  emit(o.message, 'confirm', null, { kind: 'confirm', resolve, confirmLabel: o.confirmLabel || 'Confirm', cancelLabel: o.cancelLabel || 'Cancel', danger: !!o.danger });
});
// Interactive: resolves the entered string, or null if cancelled.
toast.prompt = (opts) => new Promise((resolve) => {
  const o = typeof opts === 'string' ? { message: opts } : (opts || {});
  emit(o.message, 'prompt', null, { kind: 'prompt', resolve, confirmLabel: o.confirmLabel || 'Save', cancelLabel: o.cancelLabel || 'Cancel', defaultValue: o.defaultValue || '', placeholder: o.placeholder || '' });
});

export function onToast(fn) { listeners.add(fn); return () => listeners.delete(fn); }
