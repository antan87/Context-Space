import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationSnapshot } from '../../../../src/agent/conversation-types.js';

const fetched = vi.hoisted(() => vi.fn());
vi.mock('../../lib/requests/terminals.js', () => ({ dashboardSessionFetch: fetched }));

const chat = { id: 'room', status: 'working', entries: [{ kind: 'user', text: 'Hello' }, { kind: 'agent', text: 'Hi' }] };
/** Answers with a stream that ends after these messages, cut in places where a real one can be cut. */
function answers(...messages: unknown[]) {
  const text = messages.map((message) => `data: ${JSON.stringify(message)}\n\n`).join(': keep-alive\n\n');
  fetched.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      for (let at = 0; at < text.length; at += 7) controller.enqueue(new TextEncoder().encode(text.slice(at, at + 7)));
      controller.close();
    },
  })));
}
const asked = (call: number) => new Headers(fetched.mock.calls[call]![1].headers).get('Accept');

async function follow() {
  const { streamConversation } = await import('./conversationStream.js');
  const seen: (ConversationSnapshot | null)[] = [];
  const failure = await streamConversation('/chat', new AbortController().signal, (snapshot) => seen.push(snapshot)).then(() => null, (error: Error) => error);
  return { seen, failure };
}

beforeEach(() => { vi.resetModules(); fetched.mockReset(); });

describe('streamConversation', () => {
  it('gives the whole chat after every change, with the messages that did not change left alone', async () => {
    answers(chat, [{ at: ['entries', 1, 'text'], add: ' there' }], [{ at: ['status'], set: 'ready' }], null);
    const { seen, failure } = await follow();
    expect(failure).toBeNull();
    expect(seen).toEqual([
      chat,
      { ...chat, entries: [chat.entries[0], { kind: 'agent', text: 'Hi there' }] },
      { ...chat, status: 'ready', entries: [chat.entries[0], { kind: 'agent', text: 'Hi there' }] },
      null,
    ]);
    expect(seen[1]!.entries[0]).toBe(seen[0]!.entries[0]);
    expect(seen[2]!.entries).toBe(seen[1]!.entries);
    expect(asked(0)).toContain('chat-changes');
  });

  it('works with a server that always sends the whole chat', async () => {
    answers(chat, { ...chat, status: 'ready' });
    expect((await follow()).seen).toEqual([chat, { ...chat, status: 'ready' }]);
  });

  it('asks for the whole chat from then on when a change does not fit', async () => {
    answers(chat, [{ at: ['entries', 9, 'text'], add: '?' }]);
    const first = await follow();
    expect(first.seen).toEqual([chat]);
    expect(first.failure?.message).toContain('does not fit');
    answers(chat);
    expect((await follow()).seen).toEqual([chat]);
    expect(asked(1)).toBe('text/event-stream');
  });
});
