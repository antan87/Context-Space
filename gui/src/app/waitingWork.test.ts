import { describe, expect, it } from 'vitest';
import { waitingWork, waitsText } from './waitingWork.js';
import type { ConversationSnapshot } from '../../../src/agent/conversation-types.js';
import type { Feature } from '../types.js';

const alpha = { branchName: 'alpha', id: 'one' } as Feature;
const beta = { branchName: 'beta', id: 'two' } as Feature;
const at = '2026-10-12T10:00:00Z';
const summary = { workspaceId: alpha.id, failedChecks: [], proposals: [], closedByAi: [],
  questions: [{ id: 'd1', title: 'Format?', waiting: true as const, holdsUp: [], at },
    { id: 'd2', title: 'Optional', holdsUp: [], at }] };
const prompt = { workspaceId: beta.branchName, kind: 'question' as const, conversationId: 'room',
  requestId: '1', by: 'Codex', text: 'Which files?', at: Date.parse(at) - 1000, answerable: true };

describe('Waiting for you', () => {
  it('orders requests across sources and shows a CLI question recorded in the plan once', () => {
    const cli = { workspaceId: 'alpha', message: 'Format?', timestamp: at, id: 'r', harness: 'codex' };
    const items = waitingWork([alpha, beta], [summary], [cli], [prompt]);
    expect(items.map(item => [item.branch, item.kind])).toEqual([['beta', 'conversation'], ['alpha', 'plan']]);
  });
  it('keeps a terminal question the plan does not hold, also while the summary still describes an older one', () => {
    const ask = (message: string, minute: number) => ({ workspaceId: 'alpha', message, id: message, harness: 'codex',
      timestamp: `2026-10-12T10:0${minute}:00Z` });
    const items = waitingWork([alpha], [summary], [ask('Format?', 0), ask('Which port?', 1), ask('Delete it?', 2)], []);
    expect(items.map(item => [item.kind, item.text])).toEqual([['plan', 'Format?'], ['cli', 'Which port?'], ['cli', 'Delete it?']]);
  });
  it('says what each workspace waits for: a merge before another question, and never the name of a request', () => {
    const cli = { workspaceId: 'alpha', message: 'May I merge it into main?', timestamp: '2026-10-12T10:05:00Z', id: 'r', harness: 'codex' };
    const command = { ...prompt, kind: 'permission' as const, text: 'Permission request' };
    expect(JSON.parse(waitsText(waitingWork([alpha, beta], [summary], [cli], [command])))).toEqual({
      alpha: { since: Date.parse(at), asks: 'May I merge it into main?' }, beta: { since: prompt.at } });
    expect(JSON.parse(waitsText(waitingWork([alpha, beta], [summary], [], [prompt])))).toMatchObject({ alpha: { asks: 'Format?' }, beta: { asks: 'Which files?' } });
  });
  it('lists the terminal question once its plan answer is saved, because the agent still waits', () => {
    const cli = { workspaceId: 'alpha', message: 'Format?', timestamp: at, id: 'r', harness: 'codex' };
    expect(waitingWork([alpha], [{ ...summary, questions: [] }], [cli], []).map(item => item.kind)).toEqual(['cli']);
  });
  it('lists a change that waits for a yes in its place, and gives a new one another key', () => {
    const held = { id: 'h1', by: 'codex', at: '2026-10-12T09:00:00Z', goal: 'g', dbId: 'x', asks: [{ kind: 'dropped' as const, id: 's', title: 'Old step' }] };
    const [first, ...rest] = waitingWork([alpha], [{ ...summary, proposals: [held] }], [], []);
    expect(first).toMatchObject({ kind: 'held', text: 'Codex wants to drop a step', by: 'Codex' });
    expect(rest).toHaveLength(1);
    expect(waitingWork([alpha], [{ ...summary, proposals: [{ ...held, id: 'h2' }] }], [], [])[0]!.key).not.toBe(first!.key);
  });
  it('drops archived workspaces and supersedes a stale poll with the current stream', () => {
    expect(waitingWork([{ ...alpha, archivedAt: at }, beta], [summary], [], [prompt],
      { branch: 'beta', snapshot: null })).toEqual([]);
  });
  it('lists what the other conversations of the open workspace wait for beside the live one', () => {
    const shown = { id: 'shown', agent: 'claude', agentName: 'Claude', status: 'ready', entries: [], commands: null, model: null, effort: null,
      modeName: null, mode: null, memoryTokens: null } as ConversationSnapshot;
    const ids = (id: string) => waitingWork([beta], [], [], [prompt], { branch: 'beta', snapshot: { ...shown, id } }).map(item => item.key);
    expect(ids('shown')).toHaveLength(1);
    // The poll still has a question that the live conversation says is answered.
    expect(ids('room')).toEqual([]);
  });
  it("lists a question in an agent's last answer, unless the same workspace already lists what it asks", () => {
    const asks = { id: 'room', agent: 'Claude', waitingFor: 'reply' as const, asks: 'Should I merge?', lastAt: Date.parse(at) };
    const list = (needs: Parameters<typeof waitingWork>[1]) => waitingWork([alpha, beta], needs, [], [], undefined, { alpha: asks, beta: { ...asks, waitingFor: undefined, asks: undefined } });
    expect(list([])).toMatchObject([{ kind: 'reply', branch: 'alpha', conversationId: 'room', text: 'Should I merge?', by: 'Claude', at: Date.parse(at) }]);
    expect(list([summary]).map(item => item.kind)).toEqual(['plan']);
  });
  it('does not reuse a pending answer for a revised decision', () => {
    const before = waitingWork([alpha], [summary], [], []);
    const after = waitingWork([alpha], [{ ...summary, questions: [{ ...summary.questions[0]!, rev: 2 }] }], [], []);
    expect(after[0]?.key).not.toBe(before[0]?.key);
  });
});
