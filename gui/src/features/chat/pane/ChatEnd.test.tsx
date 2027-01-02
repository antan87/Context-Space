import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { ChatEnd } from './ChatEnd.js';
import { roomView } from './roomView.js';

vi.mock('../launchTerminal.js', () => ({
  useLaunchTerminal: () => ({ mutate: vi.fn() }),
}));

const participant = (overrides: Partial<RoomParticipantSnapshot> & Pick<RoomParticipantSnapshot, 'id' | 'agent' | 'alias'>): RoomParticipantSnapshot => ({
  agentName: overrides.alias,
  status: 'ended',
  role: 'ordinary',
  contextScope: 'all',
  model: null,
  effort: null,
  mode: null,
  modeName: null,
  memoryTokens: null,
  commands: null,
  ...overrides,
});

const makeSnapshot = (participants: RoomParticipantSnapshot[], resume?: { sessionId: string }): ConversationSnapshot => ({
  id: 'room-1',
  agent: participants[0]?.agent ?? 'claude',
  agentName: participants[0]?.agentName ?? 'Claude',
  status: 'ended',
  entries: [{ kind: 'user', text: 'Hello' }],
  commands: null,
  model: null,
  effort: null,
  modeName: null,
  mode: null,
  memoryTokens: null,
  ...(resume ? { resume } : {}),
  room: {
    participants,
    leftParticipants: [],
    focusedParticipantId: participants[0]?.id ?? null,
    agentTalkMode: 'auto',
    turnMode: 'turns',
    activeExchange: null,
    pendingHops: [],
    entryMeta: [{ entryId: 'e1', authorLabel: 'You', createdAt: 1 }],
  },
});

describe('ChatEnd', () => {
  it('renders Continue with the agent for a single ended participant and omits Continue all', () => {
    const snapshot = makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude' })]);
    const html = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot,
      room: roomView(snapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onContinueAll: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(html).toContain('Continue with Claude');
    expect(html).not.toContain('Continue all');
    expect(html).toContain('New conversation');
  });

  it('renders Continue all as the primary button when multiple participants ended', () => {
    const snapshot = makeSnapshot([
      participant({ id: 'p1', agent: 'claude', alias: 'Claude' }),
      participant({ id: 'p2', agent: 'codex', alias: 'Codex' }),
    ]);
    const html = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot,
      room: roomView(snapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onContinueAll: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(html).toMatch(/<button[^>]*bg-primary[^>]*>Continue all<\/button>/);
    expect(html).toMatch(/<button[^>]*border[^>]*>Continue with Claude<\/button>/);
    expect(html).not.toMatch(/<button[^>]*bg-primary[^>]*>Continue with Claude<\/button>/);
  });

  it('hides both Continue and Continue all when the ended chat cannot be continued', () => {
    const snapshot = {
      ...makeSnapshot([
        participant({ id: 'p1', agent: 'claude', alias: 'Claude' }),
        participant({ id: 'p2', agent: 'codex', alias: 'Codex' }),
      ], { sessionId: 'sess-1' }),
      entries: [],
      room: {
        participants: [
          participant({ id: 'p1', agent: 'claude', alias: 'Claude' }),
          participant({ id: 'p2', agent: 'codex', alias: 'Codex' }),
        ],
        leftParticipants: [],
        focusedParticipantId: 'p1',
        agentTalkMode: 'auto' as const,
        turnMode: 'turns' as const,
        activeExchange: null,
        pendingHops: [],
        entryMeta: [],
      },
    };
    const html = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot,
      room: roomView(snapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onContinueAll: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(html).not.toContain('Continue all');
    expect(html).not.toContain('Continue with Claude');
    expect(html).toContain('New conversation');
  });

  it('omits the resend warning on empty chats and fresh-scope participants', () => {
    const emptySnapshot: ConversationSnapshot = {
      ...makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude', contextScope: 'all' })]),
      entries: [],
      room: {
        ...makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude', contextScope: 'all' })]).room!,
        entryMeta: [],
      },
    };
    const emptyHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot: emptySnapshot,
      room: roomView(emptySnapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(emptyHtml).not.toContain('resends');

    const freshSnapshot = makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude', contextScope: 'fresh' })]);
    const freshHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot: freshSnapshot,
      room: roomView(freshSnapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(freshHtml).not.toContain('resends');
  });

  it('explains possible token cost for short and full history resend without claiming caching is off', () => {
    const shortSnapshot = makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude', contextScope: 'short' })]);
    const shortHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot: shortSnapshot,
      room: roomView(shortSnapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(shortHtml).toContain('resends recent messages');
    expect(shortHtml).toContain('may use extra tokens');
    expect(shortHtml).not.toMatch(/cache.*off|cache.*disabled/i);

    const allSnapshot = makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude', contextScope: 'all' })]);
    const allHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot: allSnapshot,
      room: roomView(allSnapshot, null),
      disabled: false,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(allHtml).toContain('resends earlier messages');
    expect(allHtml).toContain('may use extra tokens');
    expect(allHtml).not.toMatch(/cache.*off|cache.*disabled/i);
  });

  it('keeps disabled buttons at full opacity only while reconnecting', () => {
    const snapshot = makeSnapshot([participant({ id: 'p1', agent: 'claude', alias: 'Claude' })]);
    const connectingHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot,
      room: roomView(snapshot, null),
      disabled: true,
      connecting: true,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(connectingHtml).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*disabled:opacity-100)[^>]*>Continue with Claude<\/button>/);
    expect(connectingHtml).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*disabled:opacity-100)[^>]*>New conversation<\/button>/);

    const offlineHtml = renderToStaticMarkup(createElement(ChatEnd, {
      workspaceId: 'ws-1',
      snapshot,
      room: roomView(snapshot, null),
      disabled: true,
      connecting: false,
      onContinue: vi.fn(),
      onNew: vi.fn(),
    }));
    expect(offlineHtml).toMatch(/<button(?=[^>]*disabled="")(?=[^>]*disabled:opacity-40)[^>]*>Continue with Claude<\/button>/);
    expect(offlineHtml).not.toContain('disabled:opacity-100');
  });
});
