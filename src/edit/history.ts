/**
 * Undo/redo with whole-spec snapshots (specs are small JSON; snapshots beat inverse ops on
 * simplicity and can never drift). Immutable: every function returns a new History.
 */
export const HISTORY_CAP = 50;

export type Entry<T> = { state: T; label: string };
export type History<T> = { past: Entry<T>[]; present: Entry<T>; future: Entry<T>[] };

export function createHistory<T>(initial: T, label = "Original"): History<T> {
  return { past: [], present: { state: initial, label }, future: [] };
}

/** Record a new state. Clears redo. Keeps at most HISTORY_CAP undo steps. */
export function commit<T>(h: History<T>, state: T, label: string, cap = HISTORY_CAP): History<T> {
  const past = [...h.past, h.present];
  return { past: past.length > cap ? past.slice(past.length - cap) : past, present: { state, label }, future: [] };
}

export const canUndo = <T>(h: History<T>) => h.past.length > 0;
export const canRedo = <T>(h: History<T>) => h.future.length > 0;

export function undo<T>(h: History<T>): History<T> {
  if (!canUndo(h)) return h;
  const prev = h.past[h.past.length - 1];
  return { past: h.past.slice(0, -1), present: prev, future: [h.present, ...h.future] };
}

export function redo<T>(h: History<T>): History<T> {
  if (!canRedo(h)) return h;
  const [next, ...rest] = h.future;
  return { past: [...h.past, h.present], present: next, future: rest };
}
