import { afterEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { useSteadyCallback } from '../../lib/useSteadyCallback.js';
import { ChatMessage } from './ChatMessage.js';

const links = { workspaceRoot: '/ws', fileUrl: (path: string) => path, onOpenFile: () => {} };
/** Called for each paragraph of an answer when it is drawn. */
const drawn = vi.fn(() => null);
let root: Root;

/** The chat around the messages: it runs again for every change, with a new function for each press. */
function Chat({ texts, onReview }: { texts: string[]; onReview: (peer: string) => void }) {
  const review = useSteadyCallback((peer: string) => onReview(peer));
  const dismiss = useSteadyCallback(() => {});
  return texts.map((text, index) => (
    <ChatMessage key={index} kind="agent" text={text} workspaceId="demo" agent="claude" label="Claude" left={false} several arrive={false} links={links} renderAfterParagraph={drawn}
      authorId="claude" authorAlias="Claude" peerId="codex" peerAlias="Codex" canDismiss={false} disabled={false} onPrefillReview={review} onDismiss={dismiss} />
  ));
}
function show(texts: string[], onReview: (peer: string) => void) {
  if (!document.querySelector('#chat')) { document.body.innerHTML = '<div id="chat"></div>'; root = createRoot(document.querySelector('#chat')!); }
  flushSync(() => root.render(<Chat texts={texts} onReview={onReview} />));
}
afterEach(() => { root.unmount(); document.body.innerHTML = ''; drawn.mockClear(); });

it('draws again only the message that changed', () => {
  show(['One', 'Two', 'Three'], () => {});
  const first = drawn.mock.calls.length;
  show(['One', 'Two', 'Three'], () => {});
  expect(drawn.mock.calls.length).toBe(first);
  show(['One', 'Two', 'Three and more'], () => {});
  expect(drawn.mock.calls.length).toBe(first + first / 3);
});

it('a press on a message that was not drawn again does what the chat does now', async () => {
  const before = vi.fn(); const now = vi.fn();
  show(['One'], before);
  show(['One'], now);
  await page.getByRole('button', { name: "Ask Codex to review Claude's message" }).click();
  expect(now).toHaveBeenCalledWith('codex');
  expect(before).not.toHaveBeenCalled();
});

it('says when a message was written, and nothing when that is not known', async () => {
  const message = (at?: number) => flushSync(() => root.render(
    <ChatMessage kind="user" text="Go" at={at} workspaceId="demo" agent="claude" label="You" left={false} several={false} arrive={false} links={links} renderAfterParagraph={drawn}
      canDismiss={false} disabled={false} onPrefillReview={() => {}} onDismiss={() => {}} />));
  show([], () => {});
  const at = Date.now();
  message(at);
  const time = document.querySelector('time');
  expect(time?.dateTime).toBe(new Date(at).toISOString());
  expect(time?.textContent).toMatch(/\d/);
  message();
  expect(document.querySelector('time')).toBeNull();
});
