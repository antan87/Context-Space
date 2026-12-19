import { describe, expect, it } from 'vitest';
import type { PlanFileView } from '../plan/planFile.js';
import type { AISession, RepoChangeListing } from '../../types.js';
import { deriveWorkspaceSummary, type SummaryInput, type SummarySource } from './workspaceSummaryModel.js';

const ready = <T>(data: T): SummarySource<T> => ({ state: 'ready', data });
const plan: PlanFileView = {
  file: 'PLAN.md', source: 'file', title: 'Invoices', intro: 'Support invoice currencies.',
  checkpoints: [{ key: 'currency', title: 'Invoice currency', steps: [], decisions: [], done: true }],
  sections: [], steps: [], decisions: [], waiting: [], changes: [],
};
const verifiedAt = '2026-12-04T10:13:00Z';
const changes = (files: RepoChangeListing['files']): RepoChangeListing[] => [{ repoName: 'sdk', repoPath: '/lab/sdk', files }];
const input: SummaryInput = {
  description: 'Old goal', repos: ['/lab/sdk'], plan: ready(plan), changes: ready(changes([])),
  verification: ready([{ repoName: 'sdk', status: 'pass_dirty', command: 'npm test', exitCode: 0, verifiedAt, dirtyFiles: ['existing.ts'], freshness: 'fresh' } as const]),
  questions: ready([]), commits: ready([]), sessions: ready([]), now: Date.parse(verifiedAt),
};

describe('deriveWorkspaceSummary', () => {
  it('uses the goal and progress from the plan and completes only with an empty list', () => {
    const view = deriveWorkspaceSummary(input);
    expect(view).toMatchObject({ goal: plan.intro, focus: 'All done', complete: true, remaining: [], progress: { text: '1 of 1 checkpoint done' } });
    const open = { ...plan, checkpoints: [{ ...plan.checkpoints[0], done: false }] };
    expect(deriveWorkspaceSummary({ ...input, plan: ready(open) }).focus).toBe('Next up: Invoice currency · no steps yet');
  });

  it('counts files and finds newly listed files and newer edits to already dirty files', () => {
    const files = [
      { file: 'existing.ts', mtimeMs: Date.parse(verifiedAt) + 1 },
      { file: 'deleted.ts' },
      { file: 'unchanged.ts', type: 'unchanged' },
    ];
    const view = deriveWorkspaceSummary({ ...input, changes: ready(changes(files)) });
    expect(view).toMatchObject({ focus: 'plan done, 2 things left below', complete: false, verification: 'stale' });
    expect(view.remaining.map(row => row.kind)).toEqual(['files', 'tests']);
    expect(view.repos[0]).toMatchObject({ count: 2, test: { state: 'stale', changed: ['existing.ts', 'deleted.ts'] } });
  });

  it('keeps a pass for files that were already dirty and have not changed', () => {
    const view = deriveWorkspaceSummary({ ...input, changes: ready(changes([{ file: 'existing.ts', mtimeMs: Date.parse(verifiedAt) }])) });
    expect(view.remaining.map(row => row.kind)).toEqual(['files']);
    expect(view.repos[0].test.state).toBe('passed');
  });

  const proof = { repoName: 'sdk', status: 'pass_dirty', command: 'npm test', exitCode: 0, verifiedAt, dirtyFiles: ['existing.ts'] } as const;
  const passing = { ...proof, dirtyFiles: [...proof.dirtyFiles], freshness: 'fresh' } as const;

  it('requires a rerun after a commit even with an empty change listing', () => {
    const view = deriveWorkspaceSummary({
      ...input, verification: ready([{ ...passing, freshness: 'stale', freshnessReason: 'commits' } as const]),
    });
    expect(view).toMatchObject({ verification: 'stale', complete: false, remaining: [{ kind: 'tests' }] });
    expect(view.focus).not.toBe('All done');
    expect(view.repos[0].test).toMatchObject({ state: 'stale', reason: 'commits' });
  });

  it('withholds a pass when HEAD cannot be read', () => {
    const view = deriveWorkspaceSummary({
      ...input, verification: ready([{ ...passing, freshness: 'unknown', freshnessReason: 'head' } as const]),
    });
    expect(view).toMatchObject({ verification: 'unknown', complete: false, repos: [{ test: { state: 'unknown' } }] });
  });

  it.each([
    [['existing.ts'], 'pass', 'passed'],
    [[], 'stale', 'stale'],
    [undefined, 'unknown', 'unknown'],
  ] as const)('uses the recorded deletions %j to assess a deleted path', (deletedFiles, verification, state) => {
    const view = deriveWorkspaceSummary({
      ...input, changes: ready(changes([{ file: 'existing.ts', type: 'deleted' }])),
      verification: ready([{ ...passing, deletedFiles: deletedFiles && [...deletedFiles] }]),
    });
    expect(view).toMatchObject({ verification, repos: [{ test: { state } }] });
  });

  it.each(['skipped', 'no-tests', undefined] as const)('keeps an untested repo (%s) out of What’s left', status => {
    const view = deriveWorkspaceSummary({
      ...input, repos: ['/lab/sdk', '/lab/server'],
      changes: ready([...changes([]), { repoName: 'server', repoPath: '/lab/server', files: [] }]),
      verification: ready([passing, ...(status ? [{ ...passing, repoName: 'server', status }] : [])]),
    });
    expect(view).toMatchObject({ verification: 'idle', complete: true, remaining: [] });
  });

  it('withholds a pass when a previously dirty file has no timestamp', () => {
    const view = deriveWorkspaceSummary({ ...input, changes: ready(changes([{ file: 'existing.ts', type: 'modified' }])) });
    expect(view).toMatchObject({ verification: 'unknown', repos: [{ test: { state: 'unknown' } }] });
  });

  it('reports a failure ahead of stale tests in the header and goal', () => {
    const view = deriveWorkspaceSummary({
      ...input, repos: ['/lab/sdk', '/lab/server'],
      changes: ready([...changes([{ file: 'new.ts' }]), { repoName: 'server', repoPath: '/lab/server', files: [] }]),
      verification: ready([passing, { ...passing, repoName: 'server', status: 'fail', exitCode: 1 }]),
    });
    expect(view).toMatchObject({ verification: 'fail', focus: 'Checks failed', complete: false });
  });

  it('uses the unknown header for legacy proofs without a timestamp or a failed repo listing', () => {
    expect(deriveWorkspaceSummary({ ...input, verification: ready([{ ...passing, verifiedAt: undefined }]) }).verification).toBe('unknown');
    expect(deriveWorkspaceSummary({ ...input, changes: ready([{ ...changes([])[0], error: 'unreadable' }]) }).verification).toBe('unknown');
    expect(deriveWorkspaceSummary({ ...input, verification: ready([]) }).verification).toBe('idle');
    expect(deriveWorkspaceSummary({ ...input, verification: ready([]), changes: { state: 'error' } }).verification).toBe('idle');
  });

  it('still offers a rerun when the latest test failed', () => {
    const view = deriveWorkspaceSummary({
      ...input, verification: ready([{ repoName: 'sdk', status: 'fail', command: 'npm test', exitCode: 1, verifiedAt }]),
    });
    expect(view.remaining).toEqual([{ kind: 'tests', name: 'sdk', test: expect.objectContaining({ state: 'failed' }) }]);
    expect(view).toMatchObject({ verification: 'fail', complete: false });
  });

  it('lists no questions: an AI waiting in the chat says only "Waiting for you", before files, tests and unpushed commits', () => {
    const waiting = { ...plan, waiting: ['duplicate', 'other'], decisions: [
      { key: 'duplicate', question: 'Same question?', done: false, suggested: [] },
      { key: 'other', question: 'Another question?', done: false, suggested: [] },
    ] };
    const session: AISession = { id: 'chat', assistant: 'claude', title: '', createdAt: verifiedAt, updatedAt: verifiedAt, messageCount: 40, workspacePath: '/lab' };
    const view = deriveWorkspaceSummary({
      ...input, plan: ready(waiting), sessions: ready([session]), changes: ready(changes([{ file: 'new.ts' }])),
      questions: ready([{ id: 'q1', message: 'Same question?', timestamp: verifiedAt, harness: 'claude' }]),
      commits: ready([{ repo: 'sdk', commits: [], more: 0, unpushedBranchCommits: 3 }]),
    });
    // The Overview lists no questions (owner, 19 Dec): the waiting chat is a plain "Waiting for you", plan questions show nowhere here
    expect(view.remaining.map(row => row.kind)).toEqual(['files', 'tests', 'push']);
    expect(view.status).toBe('Waiting for you');
    expect(JSON.stringify(view)).not.toContain('Another question?');
    expect(view.activity[0]).toMatchObject({ kind: 'chat', title: expect.stringContaining('waiting for your answer') });
  });

  it('shows nothing for plan questions alone: no row, no status line, and the plan can still be all done', () => {
    const asked = { ...plan, waiting: ['ask'], decisions: [{ key: 'ask', question: 'Which flag?', done: false, suggested: [] }] };
    const view = deriveWorkspaceSummary({ ...input, plan: ready(asked) });
    expect(view.remaining).toEqual([]);
    expect(view.status).toBeUndefined();
    expect(JSON.stringify(view)).not.toContain('Which flag?');
  });

  it('is not all done until the read of chat waits succeeds: loading says so, a failed read says it could not be checked', () => {
    expect(deriveWorkspaceSummary(input)).toMatchObject({ complete: true, focus: 'All done' });
    expect(deriveWorkspaceSummary({ ...input, questions: { state: 'loading' } })).toMatchObject({ complete: false, focus: 'plan done · Loading…' });
    expect(deriveWorkspaceSummary({ ...input, questions: { state: 'error' } })).toMatchObject({ complete: false, focus: 'plan done · Some work couldn’t be checked' });
  });

  it('says Plan done, not a read failure, when the only thing open is an AI waiting in the chat', () => {
    const view = deriveWorkspaceSummary({ ...input, questions: ready([{ id: 'q1', message: 'Ship it?', timestamp: verifiedAt, harness: 'claude' }]) });
    expect(view).toMatchObject({ complete: false, focus: 'Plan done', status: 'Waiting for you', remaining: [] });
  });

  it('is not all done while an AI is still working: Plan done, beside the working status', () => {
    const view = deriveWorkspaceSummary({ ...input, live: { state: 'working', workspace: 'w', targets: [] } });
    expect(view).toMatchObject({ complete: false, focus: 'Plan done', remaining: [] });
    expect(view.status).toBeDefined();
  });

  it('keeps the read notice while an AI waits and the read of chat waits is loading or failed', () => {
    const live = { state: 'waiting' as const, workspace: 'w', targets: [] };
    expect(deriveWorkspaceSummary({ ...input, live, questions: { state: 'loading' } })).toMatchObject({ complete: false, focus: 'plan done · Loading…', status: 'Waiting for you' });
    expect(deriveWorkspaceSummary({ ...input, live, questions: { state: 'error' } })).toMatchObject({ complete: false, focus: 'plan done · Some work couldn’t be checked', status: 'Waiting for you' });
  });

  it('uses newest events, skips subagent sessions, and only counts commits proven off base and unpushed', () => {
    const commit = { sha: '1234', subject: 'Fix tests', author: 'Dev', at: verifiedAt };
    const view = deriveWorkspaceSummary({
      ...input,
      commits: ready([{ repo: 'sdk', base: 'main', branch: 'feat/invoice', more: 0, commits: [
        { ...commit, sha: 'on-base', pushed: false, onBase: true },
        { ...commit, sha: 'pushed', pushed: true }, { ...commit, pushed: false },
      ] }]),
    });
    expect(view.remaining).toEqual([{ kind: 'push', count: 1 }]);
    expect(view.activity).toEqual([expect.objectContaining({ kind: 'commit', at: verifiedAt })]);
    expect(deriveWorkspaceSummary({ ...input, commits: ready([{ repo: 'sdk', branch: 'main', more: 0, commits: [{ ...commit, pushed: false }] }]) }).remaining).toEqual([]);
  });

  it('allows completion when a detached HEAD or missing base makes the branch count inapplicable', () => {
    for (const branch of [null, 'feature']) {
      const view = deriveWorkspaceSummary({ ...input, commits: ready([{ repo: 'sdk', branch, base: null, commits: [], more: 0, unpushedBranchCommits: null }]) });
      expect(view).toMatchObject({ remaining: [], issues: [], complete: true });
    }
  });

  it('keeps test warnings while the commit list is unavailable', () => {
    const view = deriveWorkspaceSummary({
      ...input, commits: ready([{ repo: 'sdk', commits: [], more: 0, problem: 'unreadable' }]),
      changes: ready(changes([{ file: 'new.ts' }])),
    });
    expect(view.issues).toContainEqual({ source: 'commits', state: 'error' });
    expect(view.remaining.map(row => row.kind)).toEqual(['files', 'tests']);
  });

  it('puts the newest chat, plan change and commit in time order', () => {
    const chat: AISession = { id: 'chat', assistant: 'claude', title: '', createdAt: '2026-12-04T10:12:00Z', updatedAt: '2026-12-04T10:14:00Z', messageCount: 40, workspacePath: '/lab' };
    const planChange = { at: '2026-12-04T10:10:00Z', by: 'claude', action: 'ticked', kind: 'checkpoint', key: 'currency', text: 'Invoice currency' } as const;
    const commit = { sha: '1234', subject: 'Fix tests', author: 'Dev', at: '2026-12-04T09:52:00Z' };
    const view = deriveWorkspaceSummary({
      ...input, plan: ready({ ...plan, changes: [{ ...planChange, at: '2026-12-04T09:00:00Z' }, planChange] }),
      sessions: ready([{ ...chat, id: 'subagent', threadKind: 'subagent', updatedAt: '2026-12-04T10:15:00Z' }, chat]),
      commits: ready([{ repo: 'sdk', commits: [commit], more: 0 }]),
    });
    expect(view.activity.map(row => row.kind)).toEqual(['chat', 'plan', 'commit']);
    expect(view.activity[0]).toMatchObject({ title: expect.stringContaining('40 messages') });
    expect(view.activity[1].at).toBe(planChange.at);
  });

  it.each(['plan', 'questions', 'changes', 'verification', 'commits', 'sessions'] as const)('reports an unreadable %s without masking other sources', (source) => {
    const view = deriveWorkspaceSummary({ ...input, [source]: { state: 'error' } });
    expect(view.issues).toContainEqual({ source, state: 'error' });
    expect(view.repos).toHaveLength(1);
    expect(view.goal).toBe(source === 'plan' ? input.description : plan.intro);
    if (source !== 'sessions' && source !== 'questions') expect(view.complete).toBe(false);
    if (source === 'changes' || source === 'verification') expect(view.verification).toBe('unknown');
    if (source === 'changes') expect(view.repos[0]).toMatchObject({ count: null, test: { state: 'error' } });
  });

  it.each(['plan', 'questions', 'changes', 'verification', 'commits', 'sessions'] as const)('reports a loading %s without inventing a result', (source) => {
    const view = deriveWorkspaceSummary({ ...input, [source]: { state: 'loading' } });
    expect(view.issues).toContainEqual({ source, state: 'loading' });
    if (source !== 'sessions' && source !== 'questions') expect(view.complete).toBe(false);
    if (source === 'changes' || source === 'verification') expect(view.verification).toBe('loading');
    if (source === 'changes') expect(view.repos[0]).toMatchObject({ count: null, test: { state: 'loading' } });
  });

  it('leads with the repo needing attention even when the manifest lists it last', () => {
    const view = deriveWorkspaceSummary({
      ...input, repos: ['/lab/server', '/lab/sdk'], changes: ready([
        { repoName: 'server', repoPath: '/lab/server', files: [{ file: 'a' }, { file: 'b' }] },
        ...changes([{ file: 'new.ts' }]),
      ]),
    });
    expect(view.repos.map(repo => repo.name)).toEqual(['sdk', 'server']);
    expect(view.remaining[0]).toMatchObject({ kind: 'files', repos: [{ name: 'sdk', count: 1 }, { name: 'server', count: 2 }] });
  });

  it('keeps other repos usable when a change listing fails inside a successful response', () => {
    const view = deriveWorkspaceSummary({
      ...input, repos: ['/lab/sdk', '/lab/server'],
      changes: ready([...changes([{ file: 'new.ts' }]), { repoName: 'server', repoPath: '/lab/server', files: [], error: 'unreadable' }]),
    });
    expect(view.repos.map(repo => [repo.name, repo.count])).toEqual([['sdk', 1], ['server', null]]);
    expect(view.issues).toContainEqual({ source: 'changes', state: 'error' });
    expect(view.verification).toBe('stale');
  });
});
