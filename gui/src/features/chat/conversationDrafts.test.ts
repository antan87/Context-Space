import { afterEach, expect, it, vi } from 'vitest';
import type { ConversationDraft, ConversationDrafts } from './conversationDrafts.js';

const claude = { recipient: 'Claude', agentId: 'claude' };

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
  firstPort.updateConversationDrafts('workspace/a', () => ({ first: { text: 'Keep my draft', ...claude } }));

  vi.resetModules();
  vi.stubGlobal('sessionStorage', session());
  const nextPort = await import('./conversationDrafts.js');
  expect(nextPort.conversationDraftState('workspace/a').drafts).toEqual({ first: { text: 'Keep my draft', ...claude } });
  expect(nextPort.conversationDraftState('workspace/b').drafts).toEqual({});
});

it('moves an unassigned draft into a started conversation without touching drafts from other conversations', async () => {
  const { moveConversationDraft } = await import('./conversationDrafts.js');
  const current = {
    unassigned: { text: 'Ask about this' },
    earlier: { text: 'For Codex only', recipient: 'Codex' },
  };
  expect(moveConversationDraft(current, 'unassigned', 'started-1', claude)).toEqual({
    'started-1': { text: 'Ask about this', ...claude },
    earlier: { text: 'For Codex only', recipient: 'Codex' },
  });
  expect(moveConversationDraft({ earlier: current.earlier }, 'unassigned', 'started-1', claude)).toEqual({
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
  expect(next.restartConversationDraft(previous, 'new', claude, 'old')).toEqual({
    new: { text: 'Still typing', ...claude },
    other: { text: 'Different conversation', recipient: 'Codex' },
  });
  expect(next.restartConversationDraft(previous, 'new', claude)).toBe(previous);
  expect(next.restartConversationDraft(previous, 'new', claude, 'other')).toBe(previous);
  expect(next.restartConversationDraft(previous, 'new', { ...claude, recipient: 'Unknown' }, 'old')).toBe(previous);
  expect(next.restartConversationDraft({ ...previous, earlier: previous.old }, 'new', claude))
    .toMatchObject({ old: previous.old, earlier: previous.old });
  expect(next.conversationDraftState('/ws/b').drafts).toEqual({});
});

it('does not send an orphaned draft to a new conversation just because the agent matches', async () => {
  const { restartConversationDraft } = await import('./conversationDrafts.js');
  const previous = { old: { text: 'For a conversation whose owner is unknown', recipient: 'Claude' } };
  expect(restartConversationDraft(previous, 'fresh', claude)).toBe(previous);
});

it('matches a saved ID even after a rename, and keeps drafts for other IDs with the same name', async () => {
  const { restartConversationDraft } = await import('./conversationDrafts.js');
  const previous = { old: { text: 'Keep this', ...claude } };
  const renamed = { ...claude, recipient: 'Claude Code' };
  expect(restartConversationDraft(previous, 'fresh', renamed, 'old')).toEqual({
    fresh: { text: 'Keep this', ...renamed },
  });
  expect(restartConversationDraft(previous, 'fresh', { ...claude, agentId: 'fourth' }, 'old')).toBe(previous);
});

it('keeps files with a draft through edits, moves and an empty message box', async () => {
  const { changeConversationDraft, moveConversationDraft, restartConversationDraft } = await import('./conversationDrafts.js');
  const [shot, notes] = [{ id: 'a', name: 'shot.png', size: 1 }, { id: 'b', name: 'notes.txt', size: 1 }];
  let drafts: ConversationDrafts = changeConversationDraft({}, 'unassigned', {}, { files: [shot] });
  expect(drafts).toEqual({ unassigned: { text: '', files: [shot] } });
  drafts = changeConversationDraft(changeConversationDraft(drafts, 'unassigned', {}, { text: 'Look' }), 'unassigned', {}, { text: '' });
  expect(drafts.unassigned.files).toEqual([shot]);
  drafts = restartConversationDraft(drafts, 'c1', claude);
  expect(drafts).toEqual({ c1: { text: '', files: [shot], ...claude } });
  drafts = moveConversationDraft({ ...drafts, old: { text: 'Earlier', files: [shot, notes] } }, 'old', 'c1', claude);
  expect(drafts).toEqual({ c1: { text: 'Earlier', files: [shot, notes], ...claude } });
  expect(changeConversationDraft(drafts, 'c1', claude, { text: '', files: [] })).toEqual({});
  const many = (from: number, count: number) => Array.from({ length: count }, (_, index) => ({ id: `${from + index}`, name: 'a.txt', size: 1 }));
  const full: ConversationDrafts = { c1: { text: 'Six', files: many(0, 6) }, old: { text: 'Five more', files: many(6, 5) } };
  expect(moveConversationDraft(full, 'old', 'c1', claude)).toBe(full);
});
