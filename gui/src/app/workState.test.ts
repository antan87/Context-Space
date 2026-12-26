import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { RunningTerminal } from '../features/terminal/client.js';
import { ago, workState } from './workState.js';

const NOW = Date.parse('2026-12-24T10:00:00Z');
const minutes = (count: number) => NOW - count * 60_000;
const chat = (change: Partial<ConversationSummary> = {}): ConversationSummary => ({ id: 'c', title: 'c', agent: 'Claude', status: 'ready', lastAt: minutes(5), ...change });
const terminal = (lastOutput: number) => ({ workspace: 'w', state: 'running', lastOutputAt: new Date(lastOutput).toISOString() }) as unknown as RunningTerminal;

describe('what goes on in a workspace', () => {
  it('puts what waits for the person before what runs', () => {
    expect(workState(chat({ status: 'working', waitingFor: 'permission' }), [terminal(NOW)], undefined, NOW)).toEqual({ group: 'needs', icon: 'Command request', since: minutes(5) });
    expect(workState(chat({ waitingFor: 'reply' }), [], undefined, NOW)).toEqual({ group: 'needs', icon: 'Question', since: minutes(5) });
    expect(workState(chat({ status: 'working' }), [], minutes(9), NOW)).toEqual({ group: 'needs', icon: 'Question', since: minutes(9) });
  });

  it('runs while a chat, another chat or a terminal is at work', () => {
    for (const state of [workState(chat({ status: 'working' }), [], undefined, NOW), workState(chat({ otherRunning: true }), [], undefined, NOW), workState(null, [terminal(NOW - 1000)], undefined, NOW)]) {
      expect(state).toEqual({ group: 'working', icon: 'Running' });
    }
  });

  it('has stopped since the last thing said in a chat or a terminal', () => {
    expect(workState(chat({ status: 'ended' }), [], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(5) });
    expect(workState(chat(), [terminal(minutes(2))], undefined, NOW)?.since).toBe(minutes(2));
  });

  it('has stopped also when only a CLI worked here and its terminal is gone', () => {
    expect(workState({ cliAt: minutes(7) }, [], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(7) });
    expect(workState({ ...chat(), cliAt: minutes(3) }, [], undefined, NOW)?.since).toBe(minutes(3));
    expect(workState({ cliAt: minutes(7) }, [terminal(NOW - 1000)], undefined, NOW)?.group).toBe('working');
  });

  it('says nothing where no AI has worked', () => {
    expect(workState(null, [], undefined, NOW)).toBeUndefined();
    expect(workState(chat({ lastAt: undefined }), [], undefined, NOW)).toBeUndefined();
  });

  it('says how long ago in the largest whole unit', () => {
    const cases = [[0, 'now', 'just now'], [1, '1 min', '1 minute ago'], [59, '59 min', '59 minutes ago'], [60, '1 h', '1 hour ago'], [1439, '23 h', '23 hours ago'],
      [2880, '2 d', '2 days ago'], [10080 * 60, '60 w', '60 weeks ago']] as const;
    for (const [count, short, long] of cases) expect(ago(minutes(count), NOW)).toEqual({ short, long });
    expect(ago(NOW + 5000, NOW).short).toBe('now');
  });
});
