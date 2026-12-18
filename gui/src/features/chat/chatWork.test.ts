import { describe, expect, it } from 'vitest';
import type { ConversationActivity, ConversationEntry } from '../../../../src/agent/conversation-types.js';
import { currentStep, formatElapsed, groupWork, summarizeWork } from './chatWork.js';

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

  it('never counts a stopped or unbegun step as a read or a change, while a failed one still counts as run', () => {
    expect(summarizeWork([step('a', 'edit', ['x.ts'], 'stopped')])).toBe('1 step stopped');
    expect(summarizeWork([step('a', 'read', ['x.ts']), step('b', 'edit', ['y.ts'], 'stopped'), step('c', 'read', [], 'pending')]))
      .toBe('Read 1 file, 2 steps stopped');
    expect(summarizeWork([step('a', 'execute', [], 'failed')])).toBe('Ran 1 command');
  });

  it('leaves a failed read or change to the failed count, and shows a full path list as a lower bound', () => {
    expect(summarizeWork([step('a', 'edit', ['src/a.ts'], 'failed')])).toBe('');
    expect(summarizeWork([step('a', 'read', ['x.ts']), step('b', 'edit', ['y.ts'], 'failed')])).toBe('Read 1 file');
    const many = Array.from({ length: 50 }, (_, index) => `f${index}.ts`);
    expect(summarizeWork([step('a', 'read', many), step('b', 'read', ['g.ts'])])).toBe('Read 51+ files');
    expect(summarizeWork([step('a', 'edit', many.slice(0, 49))])).toBe('Changed 49 files');
  });
});

describe('currentStep', () => {
  it('names the run by the step running now, even when a later one waits', () => {
    expect(currentStep([step('a', 'read', [], 'in_progress'), step('b', 'read', [], 'pending')])).toEqual({ step: expect.objectContaining({ id: 'a' }), queued: false });
  });

  it('falls back to a waiting step, marked queued, and to nothing once all are done', () => {
    expect(currentStep([step('a', 'read'), step('b', 'read', [], 'pending')])).toEqual({ step: expect.objectContaining({ id: 'b' }), queued: true });
    expect(currentStep([step('a', 'read'), step('b', 'read', [], 'failed')])).toBeUndefined();
  });
});

describe('formatElapsed', () => {
  it('counts seconds, then minutes with padded seconds', () => {
    expect([0, 12, 59, 60, 65, 754].map(formatElapsed)).toEqual(['0s', '12s', '59s', '1m 00s', '1m 05s', '12m 34s']);
  });
});
