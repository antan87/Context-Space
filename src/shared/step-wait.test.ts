import { describe, expect, it } from 'vitest';
import type { ConversationActivity, ConversationSnapshot } from '../agent/conversation-types.js';
import { stepWait, waitsForCi } from './step-wait.js';

const run = (title: string, description?: string) => stepWait({ tool: 'execute', title, ...(description ? { description } : {}) });

describe('stepWait', () => {
  it.each([
    ['cd /repo && sleep 20 && gh pr checks 724 --watch --interval 30', 'Waiting for CI on #724', [724]],
    ['gh pr checks --watch', 'Waiting for CI', []],
    ['cd app && gh run watch 52638909943 --interval 20; rc=$?', 'Waiting for CI', []],
    ["/bin/bash -lc 'gh pr checks 12 --watch'", 'Waiting for CI on #12', [12]],
    ['for i in $(seq 1 40); do o=$(gh pr checks 660 --repo a/b | grep -v Bot); echo "$o" | grep -q pending || break; sleep 45; done', 'Waiting for CI on #660', [660]],
    ['until [ "$(gh run view 5 --json status --jq .status)" = completed ]; do sleep 60; done', 'Waiting for CI', []],
  ])('%s', (command, words, prs) => {
    expect(run(command)).toMatchObject({ words, ci: true, prs });
  });

  it.each([
    'gh pr checks "733" --watch', 'gh pr checks --watch 733', 'gh pr checks -R a/b 733 --watch', 'gh pr checks --watch --interval 30 733 2>&1',
    'gh pr checks https://github.com/a/b/pull/733 --watch',
  ])('reads the pull request of %s', (command) => {
    expect(run(command)).toMatchObject({ words: 'Waiting for CI on #733', ci: true, prs: [733] });
  });

  it('keeps the repository a command names', () => {
    for (const command of ['gh pr checks https://github.com/A/b/pull/733 --watch', 'gh pr checks 733 -R a/b --watch', 'gh pr checks 733 --repo=github.com/a/b --watch']) {
      expect(run(command)?.repo).toBe('a/b');
    }
    expect(run('gh pr checks 733 --repo "$R" --watch')).toEqual({ words: 'Waiting for CI on #733', ci: true, prs: [733] });
  });

  it('reads commands as the shell does', () => {
    expect(run('until [ "$(gh pr checks 1 | grep -c pending)" = 0 ]; do sleep 30; echo "still waiting"; done')?.prs).toEqual([1]);
    expect(run('gh pr checks 733 \\\n  --watch')?.prs).toEqual([733]);
    expect(run('/bin/bash -lc "gh pr checks \\"733\\" --watch"')).toMatchObject({ words: 'Waiting for CI on #733', ci: true, prs: [733] });
    expect(run("bash -c 'echo hi' && echo ' gh pr checks 733 --watch'")).toBeUndefined();
    expect(run('gh pr view 100 --json title && gh pr checks 733 --watch')).toEqual({ words: 'Waiting for CI on #733', ci: true, prs: [733] });
    expect(run('for x in a b; do echo $x; done; while true; do gh pr checks 733 && break; sleep 30; done')).toMatchObject({ words: 'Waiting for CI on #733', ci: true, prs: [733] });
    expect(run('echo "gh pr checks 733"; gh pr checks --watch')).toEqual({ words: 'Waiting for CI', ci: true, prs: [], currentBranch: true });
    expect(run("echo 'it is \"open'; gh pr checks 5 --watch")?.prs).toEqual([5]);
    expect(run('echo "an open quote; gh pr checks 5 --watch')).toBeUndefined();
  });

  it('recognizes gh event listen waits', () => {
    expect(run('gh event listen --resource https://github.com/a/b/pull/747 --event com.github.pull_request.check_suite.status.changed.v1'))
      .toEqual({ words: 'Waiting for CI on #747', ci: true, prs: [747], repo: 'a/b' });
    expect(run('gh event listen --resource https://github.com/a/b/pull/747 --event com.github.pull_request.review.submitted.v1'))
      .toEqual({ words: 'Waiting for pull request #747', ci: false, prs: [] });
    expect(run('echo "gh event listen --resource https://github.com/a/b/pull/747 --event com.github.pull_request.check_suite.status.changed.v1"'))
      .toBeUndefined();
  });

  it('knows a wait for the current branch from one for something it cannot read', () => {
    expect(run('gh pr checks --watch --interval 30')?.currentBranch).toBe(true);
    for (const command of ['gh pr checks "$PR" --watch', 'gh pr checks my-branch --watch', 'gh run watch 99']) {
      expect(run(command)).toEqual({ words: 'Waiting for CI', ci: true, prs: [] });
    }
  });

  it('uses the words of the agent when it says what it waits for', () => {
    expect(run('for n in 659 668; do gh pr checks $n; sleep 30; done', 'Wait for CI on #659 and #668'))
      .toEqual({ words: 'Waiting for CI on #659 and #668', ci: true, prs: [659, 668] });
    expect(run('tail -f log', 'Wait for the build to finish')).toEqual({ words: 'Waiting for the build to finish', ci: false, prs: [] });
  });

  it.each([
    'gh pr checks 733',
    'gh pr checks 733 --watch=false',
    'sleep 5; gh run view 51 --json status',
    'for i in 1 2; do curl localhost; sleep 1; done; gh pr checks 733',
    'for f in a b; do sleep 1; echo $f; done; gh pr checks 733; for x in 1 2; do echo $x; done',
    'grep -rnE "gh run watch|gh pr checks 1 --watch" src',
    "git commit -m 'for a gh pr checks 1 --watch'",
    "cat > watch.sh <<'E'\ngh pr checks 1 --watch\nE",
    'npm test',
  ])('takes %s for work', (command) => {
    expect(run(command)).toBeUndefined();
  });

  it('reads only commands', () => {
    expect(stepWait({ tool: 'read', title: 'gh pr checks 1 --watch' })).toBeUndefined();
  });
});

describe('waitsForCi', () => {
  const step = (title: string, more: Partial<ConversationActivity> = {}): ConversationActivity =>
    ({ kind: 'activity', id: title, title, tool: 'execute', status: 'in_progress', paths: [], ...more });
  const chat = (status: ConversationSnapshot['status'], ...entries: ConversationActivity[]) => waitsForCi({ status, entries } as ConversationSnapshot);
  const watch = 'gh pr checks 1 --watch';

  it('is true while the command is all that runs', () => {
    expect(chat('working', step(watch))).toBe(true);
    expect(chat('working', step('npm test', { status: 'completed' }), step(watch))).toBe(true);
    expect(chat('ready', step(watch, { background: true }))).toBe(true);
  });

  it('is false when the agent does something else, or the wait is over', () => {
    expect(chat('working', step(watch, { background: true }))).toBe(false);
    expect(chat('working', step(watch), step('npm test'))).toBe(false);
    expect(chat('ready', step(watch, { background: true, status: 'completed' }))).toBe(false);
    expect(chat('ended', step(watch, { background: true }))).toBe(false);
  });

  it('is true beside a server the agent left running, which can run all day', () => {
    expect(chat('working', step('npm run dev', { background: true }), step(watch))).toBe(true);
    expect(chat('ready', step('npm run dev', { background: true }), step(watch, { background: true }))).toBe(true);
  });

  it('is false while another agent works too', () => {
    const room = { participants: [{ status: 'working' }, { status: 'working' }] } as ConversationSnapshot['room'];
    expect(waitsForCi({ status: 'working', entries: [step(watch)], room })).toBe(false);
    const other = { participants: [{ status: 'ready' }, { status: 'working' }] } as ConversationSnapshot['room'];
    expect(waitsForCi({ status: 'ready', entries: [step(watch, { background: true }), step('npm test')], room: other })).toBe(false);
  });

  it('is false while a helper works', () => {
    const subagents = [{ status: 'running' }] as ConversationSnapshot['subagents'];
    expect(waitsForCi({ status: 'ready', entries: [step(watch, { background: true })], subagents })).toBe(false);
  });
});
