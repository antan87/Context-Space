import { expect, it, vi } from 'vitest';
import { createStore } from './smallStore.js';

it('keeps what a change does not name, and tells only those who still listen', () => {
  const store = createStore({ name: 'a', busy: false });
  const stays = vi.fn();
  const leaves = vi.fn();
  store.subscribe(stays);
  store.subscribe(leaves)();
  const before = store.get();
  store.patch({ busy: true });
  expect(store.get()).toEqual({ name: 'a', busy: true });
  expect(before).toEqual({ name: 'a', busy: false });
  expect(stays).toHaveBeenCalledTimes(1);
  expect(leaves).not.toHaveBeenCalled();
});
