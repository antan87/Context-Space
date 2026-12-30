import { describe, expect, it } from 'vitest';
import { ARCHIVED_SECTIONS, DESTINATIONS, shownSection, OLD_WORKSPACE_ADDRESSES, SECTION_LABELS, knowledgeRedirect, oldAddressToday, parseSection, visibleSection } from './destinations.js';

describe('the layout migration', () => {
  it('enables the homes delivered by the workspace menu, All work and the chat with one destination', () => {
    expect(Object.entries(DESTINATIONS).filter(([, entry]) => entry.live).map(([id]) => id)).toEqual([
      'chat', 'overview', 'goal', 'documents', 'browser', 'skills', 'viewModes', 'workspaceList', 'globalTools', 'start',
      'archived', 'notifications', 'newConversation', 'steps', 'pulls', 'insights',
    ]);
  });

  it('records the final destination and the current behavior of all seven old addresses', () => {
    expect(OLD_WORKSPACE_ADDRESSES).toEqual({
      board: { today: { section: 'board' }, final: 'board' },
      plan: { today: { section: 'board' }, final: 'plan' },
      changes: { today: { section: 'board', open: 'code-window' }, final: 'changes' },
      services: { today: { section: 'board' }, final: 'services' },
      knowledge: { today: { section: 'board', open: 'knowledge-reader' }, final: 'knowledge' },
      documents: { today: { section: 'documents' }, final: 'documents' },
      sessions: { today: { section: 'sessions' }, final: 'sessions' },
    });
    expect(oldAddressToday('toString')).toBeUndefined();
    expect(parseSection('toString')).toBe('overview');
  });
});

describe('workspace sections', () => {
  it('name every section once', () => {
    expect(Object.keys(SECTION_LABELS).sort()).toEqual(['board', 'browser', 'changes', 'chat', 'documents', 'goal', 'insights', 'overview', 'plan', 'pulls', 'services', 'sessions', 'skills', 'steps']);
    expect(SECTION_LABELS.changes).toBe('Review');
  });

  it('keep old tab URLs working, aliasing deprecated sections to board', () => {
    for (const active of ['overview', 'board', 'goal', 'documents', 'sessions', 'skills', 'steps']) {
      expect(parseSection(active)).toBe(active);
    }
    // Plan, changes, and services tabs are deprecated and alias to board
    expect(parseSection('plan')).toBe('board');
    expect(parseSection('changes')).toBe('board');
    expect(parseSection('services')).toBe('board');
    // The Knowledge tab is gone too: its old address opens the board, with Knowledge open in the reader (see knowledgeRedirect)
    expect(parseSection('knowledge')).toBe('board');
    // An unknown segment lands on the overview. No segment at all opens the board, the workspace's home.
    expect(parseSection('diff')).toBe('overview');
    expect(parseSection(undefined)).toBe('board');
    expect(parseSection(null)).toBe('board');
    expect(parseSection('')).toBe('board');
    expect(parseSection('chat')).toBe('chat');
  });

  it('show an archived workspace only its record, board, and documents', () => {
    // A deep link to a working section of an archived workspace lands on its overview.
    expect(visibleSection('changes', true)).toBe('overview');
    expect(visibleSection('insights', true)).toBe('overview');
    expect(visibleSection('sessions', true)).toBe('overview');
    // An archived workspace has no chat: a link with no section opens its board, and one to the chat shows its record.
    expect(visibleSection(parseSection(undefined), true)).toBe('board');
    expect(visibleSection('chat', true)).toBe('overview');
    expect(visibleSection('chat', false)).toBe('chat');
    expect(visibleSection(parseSection('knowledge'), true)).toBe('board');
    expect(visibleSection('board', true)).toBe('board');
    expect(visibleSection('documents', true)).toBe('documents');
    expect(visibleSection('browser', true)).toBe('overview');
    expect(visibleSection('browser', false)).toBe('browser');
    expect(visibleSection('changes', false)).toBe('changes');
  });
});

describe('addresses', () => {
  it('keeps the board for an archived workspace', () => {
    expect(SECTION_LABELS.board).toBe('Board');
    // A link to the board of an archived workspace lands on the board.
    expect(visibleSection('board', true)).toBe('board');
    expect(visibleSection('board', false)).toBe('board');
  });

  it('keeps old addresses working: active sections parse to themselves, deprecated alias to board', () => {
    for (const section of ['overview', 'sessions', 'skills', 'board', 'documents'] as const) expect(parseSection(section)).toBe(section);
    expect(parseSection('plan')).toBe('board');
    expect(parseSection('services')).toBe('board');
    // Not on the rail does not mean hidden: an active workspace still shows them.
    expect(visibleSection('sessions', false)).toBe('sessions');
    expect(visibleSection('skills', false)).toBe('skills');
  });

  it('shows an archived workspace its record, board, and documents, and nothing to act on', () => {
    expect(ARCHIVED_SECTIONS).toEqual(['overview', 'plan', 'board', 'documents']);
    // Its knowledge is still open to read: its old address opens the board with Knowledge in the reader.
    expect(knowledgeRedirect('/workspaces/old-one/knowledge')).not.toBeNull();
    expect(visibleSection(parseSection('knowledge'), true)).toBe('board');
  });

  it('sends the old Knowledge address to the board, and only that address', () => {
    expect(knowledgeRedirect('/workspaces/demo/knowledge')).toEqual({ workspaceId: 'demo', to: '/workspaces/demo/board' });
    // The id keeps its encoding in the address and is decoded for the request
    expect(knowledgeRedirect('/workspaces/feat%2Fone/knowledge')).toEqual({ workspaceId: 'feat/one', to: '/workspaces/feat%2Fone/board' });
    for (const other of ['/workspaces/demo/board', '/workspaces/demo/documents', '/workspaces/demo', '/workspaces/demo/knowledge-base', '/workspaces/knowledge', '/settings/knowledge', '/knowledge']) {
      expect(knowledgeRedirect(other)).toBeNull();
    }
  });
});

describe('shownSection', () => {
  it('opens a bare address on the Board, or on the record of an archived workspace, as the page does', () => {
    expect(shownSection('/workspaces/demo', false)).toBe('board');
    expect(shownSection('/workspaces/demo', true)).toBe('overview');
    expect(shownSection('/workspaces/demo/', true)).toBe('overview');
    expect(shownSection('/workspaces/demo/board', true)).toBe('board');
    expect(shownSection('/workspaces/demo/sessions', true)).toBe('overview');
    expect(shownSection('/workspaces/demo/documents', false)).toBe('documents');
  });
});
