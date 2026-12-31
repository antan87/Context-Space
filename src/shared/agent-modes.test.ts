import { expect, it } from 'vitest';

import { FULL_ACCESS_MODES } from '../agent/conversation-types.js';
import { modeWords } from './agent-modes.js';

it('has words for every level that asks for nothing, and none for one it does not know', () => {
  for (const mode of FULL_ACCESS_MODES) expect(modeWords(mode)).toContain('without asking');
  expect(modeWords('plan')).toBe('Reads and plans. Changes nothing.');
  expect(modeWords('constructor')).toBeUndefined();
});
