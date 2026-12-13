import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => vi.unstubAllGlobals());

it('restores a desktop draft with its original recipient after changing origin', async () => {
  const desktop = new Map<string, string>();
  vi.stubGlobal('window', { contextspaceBridge: { conversationDrafts: {
    read: (key: string) => desktop.get(key) ?? null,
    write: (key: string, value: string) => { desktop.set(key, value); return true; },
  } } });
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
