import { afterEach, expect, it, vi } from 'vitest';
import { createDraftStore, type DraftKind } from '../../lib/draftStorage.js';

afterEach(() => vi.unstubAllGlobals());

type Draft = { text: string };

function fixture() {
  const disk: Record<string, Draft> = { old: { text: 'On disk' } };
  const faults = { read: false, write: false };
  const session = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => session.get(key) ?? null,
    setItem: (key: string, value: string) => session.set(key, value),
    removeItem: (key: string) => session.delete(key),
  });
  vi.stubGlobal('window', { contextspaceBridge: { drafts: {
    read: () => { if (faults.read) throw Error('Read failed'); return JSON.stringify(disk); },
    write: (_kind: DraftKind, _workspace: string, value: Record<string, Draft | null>, recoveries: Record<string, string>) => {
      if (faults.write) return false;
      for (const [key, draft] of Object.entries(value)) {
        const recovery = recoveries?.[key];
        if (recovery && disk[key]) disk[recovery] = disk[key];
        if (draft) disk[key] = draft;
        else delete disk[key];
      }
      return true;
    },
  } } });
  return { faults, session, store: (kind: DraftKind = 'conversation') => createDraftStore<Draft>(kind) };
}

it.each(['conversation', 'line-note'] as const)('two %s writers preserve each other’s entries', (kind) => {
  const { store } = fixture();
  const first = store(kind);
  const second = store(kind);
  first.state('ws');
  second.state('ws');
  first.update('ws', (drafts) => ({ ...drafts, first: { text: 'First window' } }));
  second.update('ws', (drafts) => ({ ...drafts, second: { text: 'Second window' } }));
  expect(store(kind).state('ws').drafts).toEqual({
    old: { text: 'On disk' }, first: { text: 'First window' }, second: { text: 'Second window' },
  });
});

it('preserves unread desktop drafts when the read fails and another entry is edited', () => {
  const { faults, store } = fixture();
  const first = store();
  faults.read = true;
  expect(first.state('ws').drafts).toEqual({});
  faults.read = false;
  first.update('ws', (drafts) => ({ ...drafts, new: { text: 'Edit after failed load' } }));
  expect(store().state('ws').drafts).toEqual({
    old: { text: 'On disk' }, new: { text: 'Edit after failed load' },
  });
});

it('shows a failed write as unsaved after reload and retries it before restart', () => {
  const { faults, session, store } = fixture();
  const first = store();
  faults.write = true;
  first.update('ws', (drafts) => ({ ...drafts, old: { text: 'New text' } }));
  expect(first.state('ws').saved).toBe(false);
  expect(store().state('ws')).toEqual({ drafts: { old: { text: 'New text' } }, saved: false });
  faults.write = false;
  expect(store().state('ws').saved).toBe(true);
  session.clear();
  expect(store().state('ws').drafts.old?.text).toBe('New text');
});

it('retains the unsaved discard across reload, then removes the disk copy when a retry succeeds', () => {
  const { faults, session, store } = fixture();
  const first = store('line-note');
  faults.write = true;
  first.update('ws', () => ({}));
  expect(store('line-note').state('ws')).toEqual({ drafts: {}, saved: false });
  faults.write = false;
  expect(store('line-note').state('ws').saved).toBe(true);
  session.clear();
  expect(store('line-note').state('ws').drafts).toEqual({});
});

it.each(['conversation', 'line-note'] as const)('preserves both %s texts when the same entry is edited after a failed read', (kind) => {
  const { faults, session, store } = fixture();
  const first = store(kind);
  faults.read = true;
  expect(first.state('ws').saved).toBe(false);
  faults.read = false;
  first.update('ws', (drafts) => ({ ...drafts, old: { text: 'New text' } }));
  session.clear();
  const { drafts, saved } = store(kind).state('ws');
  expect(drafts.old?.text).toBe('New text');
  expect(Object.values(drafts)).toContainEqual({ text: 'On disk' });
  expect(saved).toBe(true);
});
