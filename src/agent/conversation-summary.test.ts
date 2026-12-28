import { describe, expect, it } from 'vitest';
import type { ConversationEntry, ConversationSnapshot } from './conversation-types.js';
import { conversationTitle, summarizeConversation } from './conversation-summary.js';

describe('summarizeConversation', () => {
  const chat = (entries: ConversationEntry[], status: ConversationSnapshot['status'] = 'ready'): ConversationSnapshot => ({
    id: 'one', agent: 'codex', agentName: 'Codex', status, entries, commands: null, model: null, effort: null, modeName: null, mode: null, memoryTokens: null,
  });
  const question = (status: 'waiting' | 'answered') => ({ kind: 'question', id: 'q', requestId: 'q', message: 'Which one?', fields: [], answerable: true, status }) as unknown as ConversationEntry;

  it('names a chat by its first message, and by its agent until there is one', () => {
    expect(summarizeConversation(chat([{ kind: 'user', text: 'Keep the draft\nafter a restart' }, { kind: 'user', text: 'And the files' }])))
      .toEqual({ id: 'one', title: 'Keep the draft', agent: 'Codex', status: 'ready' });
    expect(summarizeConversation(chat([{ kind: 'notice', text: 'Connected' }], 'starting'))).toEqual({ id: 'one', title: 'Codex', agent: 'Codex', status: 'starting' });
  });

  it('says what waits for the person, and not what was answered', () => {
    expect(summarizeConversation(chat([question('answered')], 'working'))).not.toHaveProperty('waitingFor');
    expect(summarizeConversation(chat([question('answered'), question('waiting')], 'working')).waitingFor).toBe('question');
  });
});

describe('a question in the last answer', () => {
  const said = (text: string, status: ConversationSnapshot['status'] = 'ready', after: ConversationEntry[] = []) => summarizeConversation({
    id: 'one', agent: 'claude', agentName: 'Claude', status, entries: [{ kind: 'user', text: 'Go' }, { kind: 'agent', text }, ...after],
  } as unknown as ConversationSnapshot);

  it('waits for a reply once the agent has stopped, also after a restart', () => {
    const text = 'All checks pass.\n\nShould I merge pull request #688 into main?';
    expect(said(text)).toMatchObject({ waitingFor: 'reply', asks: 'Should I merge pull request #688 into main?' });
    expect(said(text, 'ended').waitingFor).toBe('reply');
    expect(said(text, 'working')).not.toHaveProperty('waitingFor');
  });

  it('waits no longer when the person has replied or a message is on its way', () => {
    expect(said('Should I merge?', 'ready', [{ kind: 'user', text: 'Yes' }])).not.toHaveProperty('waitingFor');
    expect(summarizeConversation({ id: 'one', agent: 'claude', status: 'ready', queue: [{ id: 'q', text: 'Yes' }], entries: [{ kind: 'agent', text: 'Merge?' }] } as unknown as ConversationSnapshot))
      .not.toHaveProperty('waitingFor');
  });

  it('finds the question in a list, in bold and before a few closing words', () => {
    expect(said('**Two questions**\n\n1. **Should I merge #684?** All checks pass.\n2. Open a pull request? (I would.)\n\nAfter that I time the app.').asks)
      .toBe('Open a pull request?');
    expect(said('Did you mean "all of them?" I can wait.').asks).toBe('Did you mean "all of them?"');
  });

  it('takes no question from code, quotes, tables, headings, addresses or far back', () => {
    for (const text of ['Done. See https://example.com/a?b=c for more.', 'It uses `a ? b : c` now.', '```\nReally?\n```\nDone.', '> Why?\n\nFixed.',
      '| Ready? | Yes |\n\nDone.', '## What changed?\n\nThe menu.', 'Which one?\n' + 'A line.\n'.repeat(8), 'Done.']) {
      expect(said(text), text).not.toHaveProperty('waitingFor');
    }
  });

  it('is quick with a very long answer', () => {
    const text = `${'word? '.repeat(1)}${'a.'.repeat(200_000)}`;
    const start = performance.now();
    said(text);
    expect(performance.now() - start).toBeLessThan(500);
  });

  it('lets a card that waits go first', () => {
    const card = { kind: 'question', requestId: 'q', message: 'Which?', fields: [], answerable: true, status: 'waiting' } as unknown as ConversationEntry;
    expect(said('Should I merge?', 'ready', [card])).toMatchObject({ waitingFor: 'question' });
  });
});

describe('when a chat was last active', () => {
  it('is the time of its last words, also when a reply was written in parts', () => {
    const said = (...entryMeta: object[]) => summarizeConversation({
      id: 'one', agent: 'codex', status: 'ready', entries: [{ kind: 'user', text: 'Go' }], room: { entryMeta },
    } as unknown as ConversationSnapshot).lastAt;
    expect(said({ createdAt: 10 }, { createdAt: 20 })).toBe(20);
    expect(said({ createdAt: 10 }, { createdAt: 20, updatedAt: 45 })).toBe(45);
    expect(said({ createdAt: 10, updatedAt: 45 }, { createdAt: 20 })).toBe(45);
    expect(said({ createdAt: 10 }, { createdAt: 0 })).toBe(10);
    expect(said()).toBeUndefined();
  });

  it('knows when the person last wrote, which no answer or notice changes', () => {
    const entries = [{ kind: 'user', text: 'Go' }, { kind: 'agent', text: 'Done' }, { kind: 'user', text: 'Thanks' }, { kind: 'agent', text: 'Yes' }, { kind: 'notice', text: 'Reconnected' }];
    const sum = (count: number) => summarizeConversation({ id: 'one', agent: 'codex', status: 'ready', entries: entries.slice(0, count),
      room: { entryMeta: [10, 20, 30, 40, 50].map(createdAt => ({ createdAt })) } } as unknown as ConversationSnapshot).saidAt;
    expect([sum(0), sum(2), sum(3), sum(5)]).toEqual([undefined, 10, 30, 30]);
  });

  it('ignores notice-only conversations and later notices when computing lastAt', () => {
    const noticeOnly = summarizeConversation({
      id: 'n1', agent: 'claude', status: 'ready',
      entries: [{ kind: 'notice', text: 'Connected' }],
      room: { entryMeta: [{ createdAt: 50 }] },
    } as unknown as ConversationSnapshot);
    expect(noticeOnly.lastAt).toBeUndefined();

    const withLaterNotice = summarizeConversation({
      id: 'n2', agent: 'claude', status: 'ready',
      entries: [{ kind: 'user', text: 'Go' }, { kind: 'agent', text: 'Done' }, { kind: 'notice', text: 'Reconnected' }],
      room: { entryMeta: [{ createdAt: 10 }, { createdAt: 20, updatedAt: 25 }, { createdAt: 99 }] },
    } as unknown as ConversationSnapshot);
    expect(withLaterNotice.lastAt).toBe(25);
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
