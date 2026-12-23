import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { CHAT_HARNESSES, isConversationAgent } from './catalogue.js';

it('tests the ACP contract of every chat agent, each in its own file', () => {
  const tested = readdirSync(fileURLToPath(new URL('.', import.meta.url))).flatMap((name) => /^contract\.(.+)\.test\.ts$/.exec(name)?.[1] ?? []);
  expect(tested.sort()).toEqual(Object.keys(CHAT_HARNESSES).filter(isConversationAgent).sort());
});
