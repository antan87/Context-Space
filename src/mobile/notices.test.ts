import { expect, it } from 'vitest';
import type { OpenChat } from './chats.js';
import { noticesOf } from './notices.js';

const of = (entries: [kind: string, text: string][], shown: string[]) => noticesOf({
  id: 'c', entries: entries.map(([kind, text]) => ({ kind, text })),
  room: { participants: [], pendingHops: [], entryMeta: entries.map((_, index) => ({ entryId: `e${index}`, createdAt: index })) },
} as OpenChat, shown.map((id) => ({ id })));
const texts = (...all: string[]) => of(all.map((text) => ['notice', text]), []).map(({ text }) => text);

it('puts a notice under the message before it, and leaves out what is older than the phone shows', () => {
  const entries: [string, string][] = [['user', 'Old'], ['notice', 'Continued after the 5-hour limit reset.'], ['user', 'Go'], ['activity', ''], ['notice', 'Claude reached its 5-hour limit. Codex takes over.']];
  expect(of(entries, ['e2'])).toEqual([{ id: 'e4', after: 'e2', text: 'Claude reached its 5-hour limit. Codex takes over.', at: 4 }]);
});

it('shows what the app says itself', () => {
  const known = [
    "Did not continue: Claude's 5-hour limit is still reached.", 'Agent-to-agent limit reached (6/6 hops). Continue (+3) to allow more.',
    'Paused the queue because Codex is disconnected.', 'Dropped a queued message because its target agent left the chat.',
    "Couldn't switch to Opus; still using Sonnet.", "Couldn't set effort to High; still Medium.",
    "Couldn't confirm the switch to Plan yet; the menu shows the mode Claude reports.", 'The agent did not finish stopping.',
  ];
  expect(texts(...known)).toEqual(known);
});

it('keeps errors, paths, links and words of an agent on the computer', () => {
  expect(texts("Couldn't save conversation state: EACCES /home/me/secret", 'Sign in at https://login.example.com?code=1', 'Claude and Codex are both changing src/secret.ts right now. Check that file when they finish.',
    'Paused the queue because https://login.example.com?code=1.', 'Anything\nClaude reached its limit. Codex takes over.')).toEqual([]);
  expect(texts('Could not continue: EACCES /home/me/secret', 'Paused the queue: token abc', 'Will not continue at the reset: /home/me')).toEqual(['Could not continue.', 'Paused the queue.', 'Will not continue at the reset.']);
});
