import { Profiler } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { changeConversationDraft, updateConversationDrafts } from '../features/chat/conversationDrafts.js';
import { workspaceDraftKeys } from '../lib/draftStorage.js';
import type { Feature } from '../types.js';
import { useConversationMenuState } from './useConversationMenuState.js';

const workspace = { branchName: 'demo', workspacePath: '/ws/demo', createdAt: '2026-12-24T00:00:00.000Z' } as Feature;
let root: Root | undefined;

function Menu() {
  const { status } = useConversationMenuState(workspace, null);
  return <p>{status ?? 'Nothing'}</p>;
}
const write = (text: string) => flushSync(() => {
  updateConversationDrafts(workspaceDraftKeys(workspace).current, (current) => changeConversationDraft(current, 'chat', {}, { text }));
});

afterEach(() => { root?.unmount(); sessionStorage.clear(); });

it('says that a message is unsent, and is not drawn again for each letter of it', () => {
  document.body.innerHTML = '<div id="menu"></div>';
  root = createRoot(document.querySelector('#menu')!);
  let drawn = 0;
  flushSync(() => root!.render(<Profiler id="menu" onRender={() => { drawn += 1; }}><Menu /></Profiler>));
  expect(document.body.textContent).toBe('Nothing');
  write('H');
  expect(document.body.textContent).toBe('Unsent');
  const before = drawn;
  for (const text of ['He', 'Hel', 'Hell', 'Hello']) write(text);
  expect(drawn).toBe(before);
  write('');
  expect(document.body.textContent).toBe('Nothing');
});
