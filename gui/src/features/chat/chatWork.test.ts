import { describe, expect, it } from 'vitest';
import type { ConversationActivity, ConversationEntry, ConversationSubagent, RoomEntryMeta } from '../../../../src/agent/conversation-types.js';
import { currentStep, groupWork, helperNow, helperSeconds, stillAtWork, helperWork, stepLabel, stepRows, stepSeconds, summarizeWork, turnWork, workCount, type TurnWork } from './chatWork.js';
import { formatElapsed } from '../../lib/time.js';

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

describe('turnWork', () => {
  const by = (participantId: string | undefined, createdAt: number): RoomEntryMeta =>
    ({ entryId: `e${createdAt}`, authorLabel: participantId ?? 'You', createdAt, ...(participantId ? { participantId } : {}) });

  it('gathers all steps between two messages into one turn, under the agent\'s last words', () => {
    const turns = turnWork([
      { kind: 'user', text: 'Fix it' }, step('a', 'read'), { kind: 'agent', text: 'Found it.' }, step('b', 'edit'), { kind: 'agent', text: 'Done.' },
      { kind: 'notice', text: 'Model changed.' },
      { kind: 'user', text: 'Thanks' }, { kind: 'agent', text: 'Sure.' },
      { kind: 'user', text: 'Test it' }, step('c', 'execute', [], 'in_progress'),
    ]);
    expect(turns.map(({ key, steps, lastIndex, latest }) => [key, steps.length, lastIndex, latest])).toEqual([['a', 2, 4, false], ['c', 1, 9, true]]);
  });

  it('is not still at work on the turn before when a new message has no steps yet', () => {
    expect(turnWork([{ kind: 'user', text: 'Go' }, step('a', 'read'), { kind: 'user', text: 'More' }]).map((turn) => turn.latest)).toEqual([false]);
  });

  it('keeps agents that work at the same time apart', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Both' }, step('a', 'read'), step('b', 'read'), step('c', 'execute')],
      [by(undefined, 0), by('claude', 1), by('codex', 2), by('claude', 3)],
    );
    expect(turns.map((turn) => [turn.participantId, turn.steps.map((s) => s.id).join('+'), turn.lastIndex])).toEqual([['claude', 'a+c', 3], ['codex', 'b', 2]]);
  });

  it('leaves an agent in its turn when a message goes to another one', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Both' }, step('a', 'read'), { kind: 'user', text: 'You too' }, step('b', 'read'), step('c', 'execute')],
      [{ ...by(undefined, 0), targetParticipantIds: ['claude'] }, by('claude', 1), { ...by(undefined, 2), targetParticipantIds: ['codex'] }, by('codex', 3), by('claude', 4)],
    );
    expect(turns.map((turn) => [turn.participantId, turn.steps.length, turn.latest])).toEqual([['claude', 2, true], ['codex', 1, true]]);
  });

  it('starts a new turn when another agent sends a message', () => {
    const handoff = (at: number) => ({ ...by('claude', at), targetParticipantIds: ['codex'], turnModeLabel: 'agent-to-agent' as const });
    const turns = turnWork(
      [{ kind: 'user', text: 'Go' }, step('a', 'read'), { kind: 'agent', text: 'Check it' }, step('b', 'read'), { kind: 'agent', text: 'Again' }, step('c', 'read'), step('d', 'edit')],
      [{ ...by(undefined, 0), targetParticipantIds: ['claude'] }, by('claude', 1), handoff(2), by('codex', 3), handoff(4), by('codex', 5), by('claude', 6)],
    );
    expect(turns.map((turn) => [turn.participantId, turn.steps.length, turn.latest])).toEqual([['claude', 2, true], ['codex', 1, false], ['codex', 1, true]]);
  });

  it('starts a new turn where the agent went on by itself, and does not count the wait before it', () => {
    const timed = (id: string, startedAt: number) => ({ ...step(id, 'execute'), startedAt, endedAt: startedAt + 1_000 });
    const turns = turnWork(
      [{ kind: 'user', text: 'Go' }, timed('a', 2_000), { kind: 'agent', text: 'Started.' }, { kind: 'agent', text: 'It ended.' }, timed('b', 9_001_000)],
      [by(undefined, 1_000), by('claude', 2_000), by('claude', 4_000), { ...by('claude', 9_000_000), ownTurn: true }, by('claude', 9_001_000)],
    );
    expect(turns.map(({ steps, lastIndex, latest, seconds }) => [steps[0]!.id, lastIndex, latest, seconds])).toEqual([['a', 2, false, 3], ['b', 4, true, 2]]);
  });

  it('tells two turns apart whose first steps have the same id', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Go' }, step('a', 'read'), { kind: 'user', text: 'Again' }, step('a', 'read')],
      [by(undefined, 1), by('claude', 2), by(undefined, 3), by('claude', 4)],
    );
    expect(turns.map((turn) => turn.key)).toEqual(['e2', 'e4']);
  });

  it('counts the whole of a reply that was written in parts', () => {
    const timed = { ...step('a', 'execute'), startedAt: 1_500, endedAt: 2_000 };
    expect(turnWork([{ kind: 'user', text: 'Go' }, timed, { kind: 'agent', text: 'Done' }], [by(undefined, 1_000), by('claude', 1_500), { ...by('claude', 3_000), updatedAt: 63_000 }])[0]!.seconds).toBe(62);
  });

  it('times a turn from its message to its last step or words, and leaves out a time it does not know', () => {
    const timed = { ...step('a', 'execute'), startedAt: 2_000, endedAt: 65_000 };
    expect(turnWork([{ kind: 'user', text: 'Go' }, timed], [by(undefined, 1_000), by('claude', 2_000)])[0]!.seconds).toBe(64);
    expect(turnWork([{ kind: 'user', text: 'Go' }, timed, { kind: 'agent', text: 'Done' }], [by(undefined, 1_000), by('claude', 2_000), by('claude', 71_000)])[0]!.seconds).toBe(70);
    // Steps replayed from a saved session carry no times, and the entries only say when they were loaded.
    expect(turnWork([{ kind: 'user', text: 'Go' }, step('a', 'read')], [by(undefined, 1_000), by('claude', 1_001)])[0]).not.toHaveProperty('seconds');
  });
});

describe('turnWork times', () => {
  const by = (participantId: string | undefined, createdAt: number, more: Partial<RoomEntryMeta> = {}): RoomEntryMeta =>
    ({ entryId: `e${createdAt}`, authorLabel: participantId ?? 'You', createdAt, ...(participantId ? { participantId } : {}), ...more });
  const timed = (id: string, startedAt: number, endedAt?: number, status: ConversationActivity['status'] = 'completed') =>
    ({ ...step(id, 'execute', [], status), startedAt, ...(endedAt === undefined ? {} : { endedAt }) });

  it('does not count the agents before it when agents answer in turns', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Both' }, timed('a', 2_000, 60_000), timed('b', 61_000, 66_000)],
      [by(undefined, 1_000, { targetParticipantIds: ['claude', 'codex'], turnModeLabel: 'turns' }), by('claude', 2_000), by('codex', 61_000)],
    );
    expect(turns.map((turn) => turn.seconds)).toEqual([59, 5]);
  });

  it('does not count how long a message waited for a busy agent', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Go' }, timed('a', 2_000, 11_000), { kind: 'agent', text: 'Check it' }],
      [by(undefined, 1_000, { targetParticipantIds: ['claude'] }), by('claude', 2_000), by('claude', 300_000, { targetParticipantIds: ['codex'], turnModeLabel: 'agent-to-agent' })],
    );
    expect(turns[0]).toMatchObject({ seconds: 10, lastIndex: 2 });
  });

  it('gives no time when the app closed during a step', () => {
    const turns = turnWork([{ kind: 'user', text: 'Go' }, timed('a', 2_000, 3_000), timed('b', 4_000, undefined, 'stopped')], [by(undefined, 1_000), by('claude', 2_000), by('claude', 4_000)]);
    expect(turns[0]).not.toHaveProperty('seconds');
  });
});

const helper = (sessionId: string, anchorEntryIndex: number, more: Partial<ConversationSubagent> = {}): ConversationSubagent => ({
  sessionId, anchorEntryIndex, parentSessionId: 'root', participantId: 'claude', participantLabel: 'claude', participantHarness: 'claude',
  title: sessionId, status: 'running', updatedAt: 0, trace: [], ...more,
});

describe('helpers in a turn', () => {
  const by = (participantId: string | undefined, createdAt: number): RoomEntryMeta =>
    ({ entryId: `e${createdAt}`, authorLabel: participantId ?? 'You', createdAt, ...(participantId ? { participantId } : {}) });
  const names = (turn: TurnWork | undefined) => turn?.parts.map((part) => 'kind' in part ? part.id : part.sessionId).join('+');

  it('puts each helper among the steps of its own agent, where it was started', () => {
    const turns = turnWork(
      [{ kind: 'user', text: 'Both' }, step('a', 'read'), step('b', 'read'), step('c', 'execute'), { kind: 'user', text: 'Again' }, step('d', 'read')],
      [by(undefined, 0), by('claude', 1), by('codex', 2), by('claude', 3), by(undefined, 4), by('claude', 5)],
      [helper('first', 2), helper('second', 2), helper('last', 5)],
    );
    expect(turns.map((turn) => [turn.participantId, names(turn), workCount(turn)])).toEqual([
      ['claude', 'a+first+second+c', '2 steps · 2 helpers'], ['codex', 'b', '1 step'], ['claude', 'd+last', '1 step · 1 helper'],
    ]);
  });

  it('is a turn of its own when the agent starts with a helper, and stays the same one when steps follow', () => {
    const only = turnWork([{ kind: 'user', text: 'Go' }], [by(undefined, 1)], [helper('first', 0)]);
    expect(only).toMatchObject([{ key: 'first', latest: true, lastIndex: 0, steps: [] }]);
    expect(workCount(only[0]!)).toBe('1 helper');
    const later = turnWork([{ kind: 'user', text: 'Go' }, step('a', 'read'), { kind: 'agent', text: 'Done' }], [by(undefined, 1), by('claude', 2), by('claude', 3)], [helper('first', 0)]);
    expect(later).toMatchObject([{ key: 'first', lastIndex: 2 }]);
    expect(names(later[0])).toBe('first+a');
  });

  it('counts the time of its helpers, and not of one from an earlier session', () => {
    const work = (more: Partial<ConversationSubagent>) => turnWork([{ kind: 'user', text: 'Go' }], [by(undefined, 1_000)], [helper('first', 0, { status: 'done', ...more })])[0]!;
    expect(work({ startedAt: 2_000, endedAt: 62_000 }).seconds).toBe(61);
    expect(work({})).not.toHaveProperty('seconds');
  });

  it('says which helpers go on when the agent itself is done', () => {
    const still = (...statuses: ConversationSubagent['status'][]) => stillAtWork({ steps: [], helpers: statuses.map((status, index) => helper(`${index}`, 0, { status })) });
    expect(still('running', 'done')).toBe('1 helper is still working');
    expect(still('running', 'running')).toBe('2 helpers are still working');
    expect(still('running', 'needs-input')).toBe('A helper is waiting for your answer');
    expect(still('done', 'unknown')).toBeUndefined();
  });

  it('keeps reads before and after a helper apart', () => {
    const read = (id: string) => step(id, 'read', [`${id}.ts`]);
    expect(stepRows([read('a'), read('b'), helper('first', 0), read('c')]).map(({ key }) => key)).toEqual(['a', 'first', 'c']);
  });
});

describe('a command left running', () => {
  const left = (fields: Partial<ConversationActivity> = {}): ConversationActivity => ({ ...step('dev', 'execute', [], 'in_progress'), background: true, startedAt: 1_000, ...fields });

  it('is said when the agent is done, beside its helpers', () => {
    const helpers = [helper('a', 0, { status: 'running' })];
    expect(stillAtWork({ helpers: [], steps: [left()] })).toBe('1 command is still running');
    expect(stillAtWork({ helpers: [], steps: [left(), left()] })).toBe('2 commands are still running');
    expect(stillAtWork({ helpers, steps: [left()] })).toBe('1 helper and 1 command still running');
    expect(stillAtWork({ helpers: [], steps: [left({ status: 'completed' })] })).toBeUndefined();
  });

  it('is not what the agent is doing now', () => {
    expect(currentStep([step('a', 'read', [], 'in_progress'), left()])?.step.id).toBe('a');
    expect(currentStep([left()])).toBeUndefined();
  });

  it('does not make its turn longer when it ends later, or untimed when it was cut off', () => {
    const seconds = (fields: Partial<ConversationActivity>) => turnWork([{ ...step('a', 'read'), startedAt: 0, endedAt: 5_000 }, left(fields)])[0]!.seconds;
    expect(seconds({ status: 'completed', endedAt: 3_600_000 })).toBe(5);
    expect(seconds({ status: 'stopped' })).toBe(5);
  });
});

describe('what a helper says in its row', () => {
  const did = (...steps: ConversationActivity[]) => steps.map((entry) => ({ ...entry, createdAt: 0, outputId: entry.id }));
  const said = (kind: 'task' | 'agent' | 'finding', text: string) => ({ kind, text, createdAt: 0 });

  it('says what it is doing now, or did last', () => {
    expect(helperNow(helper('h', 0))).toBe('Starting');
    expect(helperNow(helper('h', 0, { trace: did(step('a', 'read', ['a.ts']), step('b', 'read', ['b.ts'])) }))).toBe('Read 2 files');
    expect(helperNow(helper('h', 0, { trace: did({ ...step('a', 'execute', [], 'in_progress'), description: 'Run the tests' }, step('b', 'read', ['b.ts'])) }))).toBe('Run the tests');
  });

  it('says how it ended, with the first words of its answer', () => {
    const trace = [said('task', 'Look'), said('agent', 'I look first.'), ...did(step('a', 'read')), said('agent', '\n---\n## **Sessions** end `never`:\n\nMore.')];
    expect(helperNow(helper('h', 0, { status: 'done', trace }))).toBe('Sessions end never');
    expect(helperNow(helper('h', 0, { status: 'done' }))).toBe('Done');
    expect(helperNow(helper('h', 0, { status: 'failed', error: 'no quota' }))).toBe('Failed: no quota');
    expect(helperNow(helper('h', 0, { status: 'needs-input' }))).toBe('Waiting for your answer in the chat');
    // Without a status it either only just began, or was lost on the way.
    expect(helperNow(helper('h', 0, { status: 'unknown', startedAt: 1 }))).toBe('Starting');
    expect(helperNow(helper('h', 0, { status: 'unknown', startedAt: 1, endedAt: 2 }))).toBe('Not known how it ended');
    expect(helperNow(helper('h', 0, { status: 'unknown' }))).toBe('Not known how it ended');
  });

  it('has an answer only once it is done', () => {
    const trace = [said('task', 'Look'), said('agent', 'I look first.')];
    expect(helperWork(helper('h', 0, { trace }))).toEqual({ steps: [], task: 'Look', answer: undefined });
    expect(helperWork(helper('h', 0, { trace, status: 'done' })).answer).toBe('I look first.');
  });

  it('counts its time only while it works, and never guesses it', () => {
    expect(helperSeconds(helper('h', 0, { startedAt: 1_000 }), 9_000)).toBe(8);
    expect(helperSeconds(helper('h', 0, { startedAt: 1_000, endedAt: 3_000, status: 'done' }), 9_000)).toBe(2);
    expect(helperSeconds(helper('h', 0, { startedAt: 1_000, status: 'unknown' }), 9_000)).toBeUndefined();
    expect(helperSeconds(helper('h', 0), 9_000)).toBeUndefined();
  });
});

describe('stepLabel', () => {
  const command = (title: string, description?: string) => stepLabel({ ...step('x', 'execute'), title, ...(description ? { description } : {}) });

  it('uses the agent\'s own words for a command', () => {
    expect(command('cd /home/me/app && npm test 2>&1 | tail -40', 'Run all tests')).toBe('Run all tests');
  });

  it('shortens a command without a description to what it runs', () => {
    expect(command('npm test')).toBe('Run npm test');
    expect(command('cd /home/me/app && CI=1 timeout 60 npx vitest run draft.test.ts 2>&1 | tail -25')).toBe('Run npx vitest run draft.test.ts');
    expect(command('(npm test > /tmp/log 2>&1; echo $?)')).toBe('Run npm test');
    expect(command("cd /app && python3 - <<'EOF'\nimport re\nEOF")).toBe('Run a script');
    expect(command('cd /app')).toBe('Run cd /app');
    expect(command(`grep ${'x'.repeat(200)}`)).toHaveLength(80);
  });

  it('names a file without its folders, only when the title names that one file', () => {
    expect(stepLabel({ ...step('r', 'read', ['/home/me/app/src/draft.ts']), title: 'Read src/draft.ts' })).toBe('Read draft.ts');
    expect(stepLabel({ ...step('r', 'read', ['a/x.ts', 'b/x.ts']), title: 'Read a/x.ts and b/x.ts' })).toBe('Read a/x.ts and b/x.ts');
    expect(stepLabel({ ...step('r', 'read'), title: '' })).toBe('Agent activity');
  });
});

describe('stepRows and stepSeconds', () => {
  it('puts finished reads that follow each other in one row, and nothing else', () => {
    const rows = stepRows([step('a', 'read', ['a']), step('b', 'read', ['b']), step('c', 'execute'), step('d', 'read', ['d'], 'failed'), step('e', 'read', ['e'])]);
    expect(rows.map((row) => row.steps.map((s) => s.id).join('+'))).toEqual(['a+b', 'c', 'd', 'e']);
  });

  it('counts a running step up to now and says nothing about an unknown end', () => {
    expect(stepSeconds({ ...step('a', 'execute', [], 'in_progress'), startedAt: 1_000 }, 6_400)).toBe(5);
    expect(stepSeconds({ ...step('a', 'execute'), startedAt: 1_000, endedAt: 3_000 }, 99_000)).toBe(2);
    expect(stepSeconds({ ...step('a', 'execute', [], 'stopped'), startedAt: 1_000 }, 99_000)).toBeUndefined();
    expect(stepSeconds(step('a', 'execute'), 99_000)).toBeUndefined();
  });
});
