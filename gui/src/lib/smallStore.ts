import { useSyncExternalStore } from 'react';

/** State that outlives the screen that shows it, so leaving a page keeps what was typed or is still running there. */
export function createStore<T extends object>(initial: T) {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    patch: (change: Partial<T>) => {
      state = { ...state, ...change };
      for (const listener of listeners) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type SmallStore<T extends object> = ReturnType<typeof createStore<T>>;

export function useStore<T extends object>(store: SmallStore<T>): T {
  // The second `get` is for drawing to text without a browser, as some tests do.
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
