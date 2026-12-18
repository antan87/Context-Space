import { describe, expect, it } from 'vitest';
import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';
import { conversationAvailability, conversationTitle, type ConversationViewState } from './conversationViewState.js';

const connecting: ConversationViewState = { snapshot: null, connection: 'connecting' };
const snapshot: ConversationSnapshot = {
  id: 'one', agent: 'claude', agentName: 'Claude', status: 'working', commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null,
  entries: [{ kind: 'user', text: 'Hello' }],
};

describe('conversation view state', () => {
  it('keeps the transcript during a disconnect and restores composer controls after stopping', () => {
    const live = { snapshot, connection: 'open' } as const;
    expect(conversationAvailability(live)).toEqual({ ended: false, canSend: false, canStop: true });
    const offline = { ...live, connection: 'offline' } as const;
    expect(offline.snapshot?.entries).toEqual(snapshot.entries);
    expect(conversationAvailability(offline)).toEqual({ ended: false, canSend: false, canStop: false });
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'stopping' } }).canStop).toBe(false);
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'ready' } }).canSend).toBe(true);
  });

  it('distinguishes a server restart from a workspace that has never opened a conversation', () => {
    expect(conversationAvailability({ ...connecting, connection: 'open' }).ended).toBe(false);
    expect(conversationAvailability({ connection: 'open', snapshot: { ...snapshot, status: 'ended' } }).ended).toBe(true);
  });
});

describe('conversationTitle', () => {
  it('extracts the topic from Ask prompts without showing boilerplate or internal commands', () => {
    expect(conversationTitle('About the plan step "Store the draft" in Drafts: ', 'Claude')).toBe('Store the draft');
    expect(conversationTitle('About the plan step "Store the draft" in Drafts: Check the restart case too.', 'Claude')).toBe('Store the draft');
    expect(conversationTitle('About the plan step "Store the draft" in Drafts (store-the-draft; ctxspace plan store-the-draft shows it): ', 'Claude')).toBe('Store the draft');
    expect(conversationTitle('About the board note "Export rules": What should we change?', 'Claude')).toBe('Export rules');
    expect(conversationTitle('About this board note: What is this about?', 'Claude')).toBe('What is this about?');
    expect(conversationTitle('About this board note: ', 'Claude')).toBe('Board note');
    expect(conversationTitle('About the plan question "Which time zone?" (Reports): ', 'Claude')).toBe('Which time zone?');
    expect(conversationTitle('About "Export screen" (board-pictures/export.png): ', 'Claude')).toBe('Export screen');
    expect(conversationTitle('About "Export screen" (board-pictures/export.png): Why is this clipped?', 'Claude')).toBe('Export screen');
    expect(conversationTitle('About "Export screen" (C:/repo/export.png): Why is this dark?', 'Claude')).toBe('Export screen');
    expect(conversationTitle('About "Spec v2" (docs/spec (v2).md): Check this', 'Claude')).toBe('Spec v2');
    expect(conversationTitle('About "How do we save?" (explain/x.md): ', 'Claude')).toBe('How do we save?');
    expect(conversationTitle('About board-pictures/export.png: ', 'Claude')).toBe('board-pictures/export.png');
    expect(conversationTitle('About docs/my design.md: Please review', 'Claude')).toBe('docs/my design.md');
    expect(conversationTitle('About C:/repo/export.png: Check contrast', 'Claude')).toBe('C:/repo/export.png');
    expect(conversationTitle('About board-pictures/screen (2).png: Check', 'Claude')).toBe('board-pictures/screen (2).png');
    expect(conversationTitle('About my notes.md: Check', 'Claude')).toBe('my notes.md');
    expect(conversationTitle('About board-pictures/export.png (board card "Export screen", 00000000-0000-4000-8000-000000000002): ', 'Claude')).toBe('Export screen');
    expect(conversationTitle('About explain/x.md: ', 'Claude')).toBe('explain/x.md');
    expect(conversationTitle('About sample.ts lines 2-3 (when you answer, also pin a short answer to these lines): ', 'Claude')).toBe('sample.ts');
    expect(conversationTitle('About NexusFlow/src/x.ts line 12 (when you answer, also pin a short answer to these lines): Check null', 'Claude')).toBe('NexusFlow/src/x.ts');
    expect(conversationTitle('About docs/my notes.md lines 2-3 (when you answer, also pin a short answer to these lines): ', 'Claude')).toBe('docs/my notes.md');
    expect(conversationTitle('About commit a111111 "feat: add CSV writer" in NexusFlow: ', 'Claude')).toBe('feat: add CSV writer');
    expect(conversationTitle('About commit a111111: ', 'Claude')).toBe('Commit a111111');
  });

  it('keeps ordinary first messages to a few words and falls back when empty', () => {
    expect(conversationTitle('Keep the draft', 'Claude')).toBe('Keep the draft');
    expect(conversationTitle('Line one\nLine two', 'Claude')).toBe('Line one');
    expect(conversationTitle('Why does the conversation title repeat the whole first message instead of showing just a few words?', 'Claude'))
      .toBe('Why does the conversation title repeat the whole…');
    expect(conversationTitle('About that: why did it fail?', 'Claude')).toBe('About that: why did it fail?');
    expect(conversationTitle('About Mr. Smith: why did it fail?', 'Claude')).toBe('About Mr. Smith: why did it fail?');
    expect(conversationTitle('About the plan step "" in Drafts: Why is this empty?', 'Claude')).toBe('Why is this empty?');
    expect(conversationTitle('About the plan step "" in Drafts: ', 'Claude')).toBe('Plan step');
    expect(conversationTitle('.'.repeat(60), 'Claude')).toBe('Conversation with Claude');
    const emojiTitle = conversationTitle(`${'a'.repeat(54)}🚀 tail`, 'Claude');
    expect(emojiTitle).toBe(`${'a'.repeat(54)}🚀…`);
    expect(emojiTitle.isWellFormed()).toBe(true);
    expect(conversationTitle('   \n  ', 'Codex')).toBe('Conversation with Codex');
    expect(conversationTitle('   \n  ', '')).toBe('Conversation');
    expect(conversationTitle(undefined, 'Claude')).toBe('New conversation');
    expect(conversationTitle(undefined, 'Codex')).toBe('New conversation');
    expect(conversationTitle(undefined, '')).toBe('New conversation');
    // A conversation restored after a restart, or whose agent failed to start, has ended with no message: it is not new.
    expect(conversationTitle(undefined, 'Claude', true)).toBe('Conversation with Claude');
    expect(conversationTitle(undefined, '', true)).toBe('Conversation');
    expect(conversationTitle('Fix the login bug', 'Claude', true)).toBe('Fix the login bug');
  });
});
