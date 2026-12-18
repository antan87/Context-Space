import { describe, expect, it } from 'vitest';
import type { ConversationActivity, ConversationEntry } from '../../../../src/agent/conversation-types.js';
import { formatElapsed, groupWork, summarizeWork } from './chatWork.js';

const step = (id: string, tool: string | undefined, paths: string[] = [], status: ConversationActivity['status'] = 'completed'): ConversationActivity =>
  ({ kind: 'activity', id, title: id, status, paths, ...(tool ? { tool } : {}) });

describe('groupWork', () => {
  it('folds each run of tool calls between words into one item and keeps everything else in order', () => {
    const entries: ConversationEntry[] = [
      { kind: 'user', text: 'Fix it' },
      step('a', 'read'), step('b', 'search'),
      { kind: 'agent', text: 'Found it.' },
      step('c', 'edit'),
      { kind: 'notice', text: 'Stopped.' },
    ];
    expect(groupWork(entries).map((item) => item.type === 'work' ? item.steps.map((s) => s.id).join('+') : item.entry.kind))
      .toEqual(['user', 'a+b', 'agent', 'c', 'notice']);
  });

  it('keeps a run\'s key while it grows, so an opened run stays open', () => {
    const first = groupWork([{ kind: 'user', text: 'Go' }, step('a', 'read')]);
    const later = groupWork([{ kind: 'user', text: 'Go' }, step('a', 'read'), step('b', 'execute')]);
    expect(first[1]).toMatchObject({ type: 'work', key: 'a:1' });
    expect(later[1]).toMatchObject({ type: 'work', key: 'a:1' });
  });
});

describe('summarizeWork', () => {
  it('says what a run did, counting the files each read or edit names', () => {
    expect(summarizeWork([step('a', 'read', ['x.ts', 'y.ts']), step('b', 'read'), step('c', 'execute'), step('d', 'execute')]))
      .toBe('Read 3 files, ran 2 commands');
    expect(summarizeWork([step('a', 'edit', ['x.ts']), step('b', 'search'), step('c', 'fetch'), step('d', 'think')]))
      .toBe('Changed 1 file, ran 1 search, fetched 1 page, thought it through');
  });

  it('counts steps of unknown kind without guessing what they did', () => {
    expect(summarizeWork([step('a', undefined), step('b', 'other')])).toBe('2 steps');
    expect(summarizeWork([step('a', 'read'), step('b', undefined)])).toBe('Read 1 file, took 1 other step');
  });
});

describe('formatElapsed', () => {
  it('counts seconds, then minutes with padded seconds', () => {
    expect([0, 12, 59, 60, 65, 754].map(formatElapsed)).toEqual(['0s', '12s', '59s', '1m 00s', '1m 05s', '12m 34s']);
  });
});
