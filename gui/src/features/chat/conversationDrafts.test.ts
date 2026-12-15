import { afterEach, expect, it, vi } from 'vitest';
import type { ConversationDraft, ConversationDrafts } from './conversationDrafts.js';

function setupDesktop() {
  const desktop = new Map<string, ConversationDrafts>();
  vi.stubGlobal('window', { contextspaceBridge: { drafts: {
    read: (_kind: string, key: string) => desktop.has(key) ? JSON.stringify(desktop.get(key)) : null,
    write: (_kind: string, key: string, changes: Record<string, ConversationDraft | null>) => {
      const drafts = { ...desktop.get(key) };
      for (const [id, draft] of Object.entries(changes)) {
        if (draft) drafts[id] = draft;
        else delete drafts[id];
      }
      desktop.set(key, drafts);
      return true;
    },
  } } });
}

afterEach(() => vi.unstubAllGlobals());

it('restores a desktop draft with its original recipient after changing origin', async () => {
  setupDesktop();
  const session = () => ({ getItem: () => null, removeItem: vi.fn() });
  vi.stubGlobal('sessionStorage', session());
  const firstPort = await import('./conversationDrafts.js');
  firstPort.updateConversationDrafts('workspace/a', () => ({ first: { text: 'Keep my draft', recipient: 'Claude' } }));

  vi.resetModules();
  vi.stubGlobal('sessionStorage', session());
  const nextPort = await import('./conversationDrafts.js');
  expect(nextPort.conversationDraftState('workspace/a').drafts).toEqual({ first: { text: 'Keep my draft', recipient: 'Claude' } });
  expect(nextPort.conversationDraftState('workspace/b').drafts).toEqual({});
});

it('moves an unassigned draft into a started conversation without touching drafts from other conversations', async () => {
  const { moveConversationDraft } = await import('./conversationDrafts.js');
  const current = {
    unassigned: { text: 'Ask about this' },
    earlier: { text: 'For Codex only', recipient: 'Codex' },
  };
  expect(moveConversationDraft(current, 'unassigned', 'started-1', 'Claude')).toEqual({
    'started-1': { text: 'Ask about this', recipient: 'Claude' },
    earlier: { text: 'For Codex only', recipient: 'Codex' },
  });
  expect(moveConversationDraft({ earlier: current.earlier }, 'unassigned', 'started-1', 'Claude')).toEqual({
    earlier: current.earlier,
  });
});

it('restores a draft in a restarted conversation with a new id and the same agent', async () => {
  vi.resetModules();
  setupDesktop();
  vi.stubGlobal('sessionStorage', { getItem: () => null, removeItem: vi.fn() });
  const first = await import('./conversationDrafts.js');
  first.updateConversationDrafts('/ws/a', () => ({
    old: { text: 'Still typing', recipient: 'Claude' },
    other: { text: 'Different conversation', recipient: 'Codex' },
  }));
  vi.resetModules();
  const next = await import('./conversationDrafts.js');
  const previous = next.conversationDraftState('/ws/a').drafts;
  expect(next.restartConversationDraft(previous, 'new', 'Claude', 'old')).toEqual({
    new: { text: 'Still typing', recipient: 'Claude' },
    other: { text: 'Different conversation', recipient: 'Codex' },
  });
  expect(next.restartConversationDraft(previous, 'new', 'Claude')).toBe(previous);
  expect(next.restartConversationDraft(previous, 'new', 'Claude', 'other')).toBe(previous);
  expect(next.restartConversationDraft(previous, 'new', 'Unknown')).toBe(previous);
  expect(next.restartConversationDraft({ ...previous, earlier: previous.old }, 'new', 'Claude'))
    .toMatchObject({ old: previous.old, earlier: previous.old });
  expect(next.conversationDraftState('/ws/b').drafts).toEqual({});
});

it('does not send an orphaned draft to a new conversation just because the agent matches', async () => {
  const { restartConversationDraft } = await import('./conversationDrafts.js');
  const previous = { old: { text: 'For a conversation whose owner is unknown', recipient: 'Claude' } };
  expect(restartConversationDraft(previous, 'fresh', 'Claude')).toBe(previous);
});
