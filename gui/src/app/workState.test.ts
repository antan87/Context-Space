import { describe, expect, it } from 'vitest';
import type { ConversationSummary } from '../../../src/agent/conversation-summary.js';
import type { RunningTerminal } from '../lib/requests/terminals.js';
import { terminalWorkAt, workState } from './workState.js';
import { shortAge } from '../lib/time.js';

const NOW = Date.parse('2026-12-24T10:00:00Z');
const minutes = (count: number) => NOW - count * 60_000;
const chat = (change: Partial<ConversationSummary> = {}): ConversationSummary => ({ id: 'c', title: 'c', agent: 'Claude', status: 'ready', lastAt: minutes(5), ...change });
const terminal = (lastOutput: number, extra: Partial<RunningTerminal> = {}) => ({ workspace: 'w', state: 'running', lastOutputAt: new Date(lastOutput).toISOString(), ...extra }) as unknown as RunningTerminal;

describe('what goes on in a workspace', () => {
  it('puts what waits for the person before what runs', () => {
    expect(workState(chat({ status: 'working', waitingFor: 'permission' }), [terminal(NOW)], undefined, NOW)).toEqual({ group: 'needs', icon: 'Command request', since: minutes(5), lastWorkAt: NOW });
    expect(workState(chat({ waitingFor: 'reply' }), [], undefined, NOW)).toEqual({ group: 'needs', icon: 'Question', since: minutes(5), lastWorkAt: minutes(5) });
    expect(workState(chat({ status: 'working' }), [], { since: minutes(9) }, NOW)).toEqual({ group: 'needs', icon: 'Question', since: minutes(9), lastWorkAt: minutes(5) });
  });

  it('runs while a chat, another chat or a terminal is at work', () => {
    for (const state of [workState(chat({ status: 'working' }), [], undefined, NOW), workState(chat({ otherRunning: true }), [], undefined, NOW), workState(null, [terminal(NOW - 1000)], undefined, NOW)]) {
      expect(state).toEqual({ group: 'working', icon: 'Running', lastWorkAt: NOW });
    }
  });

  it('shows a goal that is reached until the person writes again, and never over a question or running work', () => {
    const goal = { summary: 'The export works.', by: 'claude', at: new Date(minutes(4)).toISOString() };
    const said = (at: number, more: Partial<ConversationSummary> = {}) => workState(chat({ saidAt: at, ...more }), [], undefined, NOW, goal);
    expect(said(minutes(6))).toEqual({ group: 'done', icon: 'Goal reached', reached: 'The export works.', since: minutes(4), lastWorkAt: minutes(4) });
    expect(said(minutes(3))?.icon).toBe('Stopped');
    expect(said(minutes(6), { waitingFor: 'question' })?.icon).toBe('Question');
    expect(said(minutes(6), { status: 'working' })?.icon).toBe('Running');
    expect(said(minutes(6), { status: 'ready', waitsForCi: true })).toMatchObject({ group: 'working', icon: 'Waiting for CI' });
    expect(workState(null, [], undefined, NOW, goal)?.icon).toBe('Goal reached');
    expect(workState(null, [], undefined, NOW, { ...goal, at: '' })).toBeUndefined();
  });

  it('has stopped since the last thing said in a chat or a terminal', () => {
    expect(workState(chat({ status: 'ended' }), [], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(5), lastWorkAt: minutes(5) });
    expect(workState(chat(), [terminal(minutes(2))], undefined, NOW)?.since).toBe(minutes(2));
    expect(workState({ ...chat(), workedAt: minutes(1) }, [], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(1), lastWorkAt: minutes(1) });
  });

  it('has stopped also when only a CLI worked here and its terminal is gone', () => {
    expect(workState({ cliAt: minutes(7) }, [], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(7), lastWorkAt: minutes(7) });
    expect(workState({ ...chat(), cliAt: minutes(3) }, [], undefined, NOW)?.since).toBe(minutes(3));
    expect(workState({ cliAt: minutes(7) }, [terminal(NOW - 1000)], undefined, NOW)?.group).toBe('working');
  });

  it('ignores idle terminal starts when computing work state and timestamps', () => {
    const idle = terminal(NOW - 1000, { idleStart: true });
    expect(terminalWorkAt(idle)).toBe(0);
    expect(workState(null, [idle], undefined, NOW)).toBeUndefined();
    expect(workState(chat({ lastAt: minutes(20) }), [idle], undefined, NOW)).toEqual({ group: 'stopped', icon: 'Stopped', since: minutes(20), lastWorkAt: minutes(20) });
    expect(terminalWorkAt(terminal(NOW - 5000, { lastWorkAt: new Date(minutes(3)).toISOString() }))).toBe(minutes(3));
  });

  it('tells a question to push, merge or release from any other, wherever it was asked', () => {
    const ship = 'Asks to push, merge or release';
    const merge = 'May I merge #702 into main?';
    expect(workState(chat({ waitingFor: 'reply', asks: merge }), [], undefined, NOW)).toMatchObject({ group: 'needs', icon: ship, asks: merge });
    expect(workState(chat({ waitingFor: 'question', asks: merge }), [], undefined, NOW)?.icon).toBe(ship);
    // From a terminal or the plan, also while the chat asks something else.
    expect(workState(null, [], { since: minutes(1), asks: merge }, NOW)).toMatchObject({ icon: ship, asks: merge });
    expect(workState(chat({ waitingFor: 'reply', asks: 'Which one?' }), [], { since: minutes(1), asks: merge }, NOW)?.icon).toBe(ship);
    expect(workState(chat({ waitingFor: 'reply', asks: 'Which one?' }), [], undefined, NOW)).toMatchObject({ icon: 'Question', asks: 'Which one?' });
    // The icon and the question always belong together.
    expect(workState(chat({ waitingFor: 'reply', asks: merge }), [], { since: minutes(1), asks: 'Which one?' }, NOW)).toMatchObject({ icon: ship, asks: merge });
    // A command stops the agent now, so it keeps its own icon.
    expect(workState(chat({ waitingFor: 'permission' }), [], { since: minutes(1), asks: merge }, NOW)?.icon).toBe('Command request');
    // It works again once it has its answer.
    expect(workState(chat({ status: 'working' }), [], undefined, NOW)?.icon).toBe('Running');
  });

  it('does not take a question without a date for work', () => {
    expect(workState(null, [], { since: 0 }, NOW)).toMatchObject({ group: 'needs', icon: 'Question', lastWorkAt: 0 });
    expect(workState(chat({ lastAt: minutes(9000) }), [], { since: 0 }, NOW)).toMatchObject({ group: 'needs', lastWorkAt: minutes(9000) });
  });

  it('says nothing where no AI has worked', () => {
    expect(workState(null, [], undefined, NOW)).toBeUndefined();
    expect(workState(chat({ lastAt: undefined }), [], undefined, NOW)).toBeUndefined();
  });

  it('says how long ago in the largest whole unit', () => {
    const cases = [[0, 'now', 'just now'], [1, '1 min', '1 minute ago'], [59, '59 min', '59 minutes ago'], [60, '1 h', '1 hour ago'], [1439, '23 h', '23 hours ago'],
      [2880, '2 d', '2 days ago'], [10080 * 60, '60 w', '60 weeks ago']] as const;
    for (const [count, short, long] of cases) expect(shortAge(minutes(count), NOW)).toEqual({ short, long });
    expect(shortAge(NOW + 5000, NOW).short).toBe('now');
  });
});
