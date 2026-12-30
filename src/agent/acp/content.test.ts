import { expect, it } from 'vitest';
import { upsertActivity } from './content.js';

it('a command keeps the folder its agent told beside it, also when a later update leaves it out', () => {
  const known = new Map();
  const id = { toolCallId: 'run' };
  const input = { command: 'npm test', cwd: '/work/packages/a' };
  expect(upsertActivity(known, { ...id, sessionUpdate: 'tool_call', title: 'npm test', kind: 'execute', rawInput: input })?.folder).toBe('/work/packages/a');
  expect(upsertActivity(known, { ...id, sessionUpdate: 'tool_call_update', status: 'completed' })?.folder).toBe('/work/packages/a');
  // Only a command runs somewhere.
  expect(upsertActivity(new Map(), { ...id, sessionUpdate: 'tool_call', title: 'Look', kind: 'read', rawInput: input })).not.toHaveProperty('folder');
});
