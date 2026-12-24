/**
 * Finishing two repositories at once, with real Git and a stand-in for GitHub's command: what was looked at is what is sent,
 * and a run that stopped half-way is taken up again without doing anything twice.
 */
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execa } from 'execa';

import { finishWorkspace } from './finish.js';
import { isolateWorkspaceRepo } from '../../workspaces/isolate.js';
import { evaluateProgression } from '../plan/progression-policy.js';
import { verifyWorkspace } from '../workspace/verify.js';
import { saveFeatureConfig } from '../workspace/workspace.js';

const git = async (cwd: string, ...args: string[]) => (await execa('git', args, { cwd })).stdout.trim();
const posix = process.platform !== 'win32';
let root: string;
let ws: string;
const work = (name: string) => path.join(ws, name);
const remote = (name: string) => path.join(root, `${name}.git`);
const remoteHead = (name: string) => git(remote(name), 'rev-parse', 'feat/two');
const pushes = async () => (await fs.readFile(path.join(root, 'pushes'), 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
const prs = async (): Promise<{ repo: string; head: string }[]> => JSON.parse(await fs.readFile(path.join(root, 'prs.json'), 'utf8').catch(() => '[]'));

/** `gh` as far as finishing uses it. It keeps its pull requests in a file, and can lose the answer after it made one. */
const GH = `
const fs = require('node:fs'); const path = require('node:path'); const { execFileSync } = require('node:child_process');
const root = process.env.STAND_IN_ROOT; const file = path.join(root, 'prs.json'); const args = process.argv.slice(2);
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
const repo = path.basename(process.cwd());
const value = (name) => args[args.indexOf(name) + 1];
if (args[0] === '--version' || args[0] === 'auth') process.exit(0);
if (args[1] === 'list') {
  console.log(JSON.stringify(all.filter((pr) => pr.repo === repo && pr.head === value('--head'))));
} else if (args[1] === 'create') {
  const headRefOid = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim();
  const url = 'https://github.com/o/' + repo + '/pull/' + (all.length + 1);
  fs.writeFileSync(file, JSON.stringify([...all, { repo, head: value('--head'), url, state: 'OPEN', headRefOid, isCrossRepository: false }]));
  if (fs.existsSync(path.join(root, 'lose-pr-answer'))) { fs.rmSync(path.join(root, 'lose-pr-answer')); console.error('connection reset'); process.exit(1); }
  console.log(url);
}
`;

/** `git` that notes every push that changed something, and can lose the answer after one arrived. */
const GIT = (real: string) => `#!/bin/sh
if [ "$1" = ls-remote ] && [ -f "$STAND_IN_ROOT/no-answer" ]; then echo "fatal: unable to access" >&2; exit 128; fi
if [ "$1" = push ]; then
  out=$("${real}" "$@" 2>&1); code=$?
  case "$out" in *"up-to-date"*|*"up to date"*) ;; *) [ $code = 0 ] && basename "$PWD" >> "$STAND_IN_ROOT/pushes";; esac
  if [ $code = 0 ] && [ -f "$STAND_IN_ROOT/lose-push-answer" ]; then
    rm "$STAND_IN_ROOT/lose-push-answer"; "${real}" update-ref -d refs/remotes/origin/feat/two; echo "fatal: the connection was reset" >&2; exit 128
  fi
  echo "$out" >&2; exit $code
fi
exec "${real}" "$@"
`;

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cs-two-')));
  ws = path.join(root, 'ws');
  await fs.mkdir(ws);
  const hosts: string[] = [];
  for (const name of ['api', 'web']) {
    const host = path.join(root, 'hosts', name);
    await fs.mkdir(host, { recursive: true });
    await git(host, 'init', '-b', 'main');
    await git(host, 'config', 'user.name', 'Test');
    await git(host, 'config', 'user.email', 'test@example.com');
    await fs.writeFile(path.join(host, 'page.txt'), 'one\n');
    await git(host, 'add', '.');
    await git(host, 'commit', '-m', 'initial');
    await git(root, 'init', '--bare', '-b', 'main', remote(name));
    await git(host, 'remote', 'add', 'origin', remote(name));
    await git(host, 'push', '-u', 'origin', 'main');
    hosts.push(host);
  }
  await saveFeatureConfig(ws, {
    id: 'ws', mode: 'in-place', branchName: 'feat/two', description: 'two repositories', repos: hosts, originalRepos: hosts,
    assistants: [], workspacePath: ws, createdAt: new Date().toISOString(),
  });
  for (const name of ['api', 'web']) {
    await isolateWorkspaceRepo(ws, name, { branchName: 'feat/two' });
    await fs.writeFile(path.join(work(name), 'page.txt'), 'two\n');
  }
  await verifyWorkspace(ws, { allowDirty: true });

  const bin = path.join(root, 'bin');
  await fs.mkdir(bin);
  const real = (await execa('which', ['git'])).stdout.trim();
  await fs.writeFile(path.join(bin, 'gh.cjs'), GH);
  await fs.writeFile(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'gh.cjs')}" "$@"\n`, { mode: 0o755 });
  await fs.writeFile(path.join(bin, 'git'), GIT(real), { mode: 0o755 });
  vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
  vi.stubEnv('STAND_IN_ROOT', root);
}, 60_000);

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
});

const choice = { message: 'feat: two', createPrs: true };
async function look() {
  const preview = await finishWorkspace(ws, { ...choice, dryRun: true });
  return { preview, reviewed: Object.fromEntries(preview.repos.map((repo) => [repo.name, repo.reviewed!])) };
}

/** Someone else gets a commit into a repository's main branch, and this side hears of it. */
async function advanceBase(name: string) {
  const other = path.join(root, `${name}-other`);
  await git(root, 'clone', remote(name), other);
  await fs.writeFile(path.join(other, 'page.txt'), 'theirs\n');
  await git(other, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-am', 'theirs');
  await git(other, 'push', 'origin', 'main');
  await git(work(name), 'fetch', 'origin');
}

it.skipIf(!posix)('sends nothing anywhere when one repository changed after it was looked at, and the other keeps its evidence', { timeout: 60_000 }, async () => {
  const first = await look();
  expect(first.preview.repos.map(({ name, wouldCommit, wouldPush, wouldOpenPr, changedFiles }) => ({ name, wouldCommit, wouldPush, wouldOpenPr, changedFiles })))
    .toEqual(['api', 'web'].map((name) => ({ name, wouldCommit: true, wouldPush: true, wouldOpenPr: true, changedFiles: 1 })));

  // An edit that does not move HEAD.
  await fs.writeFile(path.join(work('api'), 'page.txt'), 'three\n');
  const policy = await evaluateProgression(ws);
  expect(policy.repos.map(({ name, state }) => [name, state])).toEqual([['api', 'stale'], ['web', 'no-tests']]);
  const refused = await finishWorkspace(ws, { ...choice, reviewed: first.reviewed, override: { reason: 'only the look matters here' } });
  expect(refused).toMatchObject({ blocked: true, changedSince: ['api'] });

  // Only the other repository's base moves on.
  await verifyWorkspace(ws, { allowDirty: true });
  const second = await look();
  await advanceBase('web');
  expect(await finishWorkspace(ws, { ...choice, reviewed: second.reviewed })).toMatchObject({ blocked: true, changedSince: ['web'] });
  expect((await evaluateProgression(ws)).repos.every((repo) => repo.ready)).toBe(true);
  const third = await look();
  expect(third.preview.repos.map((repo) => repo.baseMoved)).toEqual([undefined, { commits: 1, files: ['page.txt'] }]);

  // The one push was the other person's.
  expect(await pushes()).toEqual(['web-other']);
  expect(await git(work('api'), 'log', '--format=%s')).toBe('initial');
  expect(await finishWorkspace(ws, { ...choice, reviewed: { api: third.reviewed.api! } })).toMatchObject({ blocked: true, changedSince: ['web'] });
});

it.skipIf(!posix)('takes up a finish that lost answers and a remote, with one push and one pull request for each repository', { timeout: 60_000 }, async () => {
  await fs.writeFile(path.join(root, 'lose-push-answer'), '');
  await fs.writeFile(path.join(root, 'lose-pr-answer'), '');
  await fs.rename(remote('web'), `${remote('web')}-away`);
  const first = await finishWorkspace(ws, { ...choice, reviewed: (await look()).reviewed });
  const [api, web] = first.repos;
  // Both answers were lost, and both things had happened.
  expect(api).toMatchObject({ committed: true, pushed: true, prUrl: 'https://github.com/o/api/pull/1' });
  expect(web).toMatchObject({ committed: true, pushed: false, pushUnknown: true });
  expect(first.safeToCleanup).toBe(false);

  await fs.rename(`${remote('web')}-away`, remote('web'));
  const again = await look();
  expect(again.preview.repos[0]).toMatchObject({ wouldCommit: false, wouldPush: false, prUrl: 'https://github.com/o/api/pull/1' });
  const second = await finishWorkspace(ws, { ...choice, reviewed: again.reviewed });
  expect(second).toMatchObject({ resumedFrom: 'partial', safeToCleanup: true });
  expect(second.repos).toMatchObject([
    { committed: false, pushed: false, prUrl: 'https://github.com/o/api/pull/1' },
    { committed: false, pushed: true, prUrl: 'https://github.com/o/web/pull/2' },
  ]);

  expect(await pushes()).toEqual(['api', 'web']);
  expect((await prs()).map((pr) => pr.repo)).toEqual(['api', 'web']);
  for (const name of ['api', 'web']) {
    expect(await git(work(name), 'log', '--format=%s')).toBe('feat: two\ninitial');
    expect(await remoteHead(name)).toBe(await git(work(name), 'rev-parse', 'HEAD'));
    expect(await git(remote(name), 'log', '--format=%s', 'main')).toBe('initial');
  }
});

it.skipIf(!posix)('says it does not know when neither the push nor the remote answers, and finds out on the next finish', { timeout: 60_000 }, async () => {
  await fs.writeFile(path.join(root, 'lose-push-answer'), '');
  await fs.writeFile(path.join(root, 'no-answer'), '');
  const first = await finishWorkspace(ws, choice);
  expect(first.repos[0]).toMatchObject({ pushed: false, pushUnknown: true, error: expect.stringContaining('may have arrived') });
  expect(first.repos[1]).toMatchObject({ pushed: true });

  await fs.rm(path.join(root, 'no-answer'));
  const second = await finishWorkspace(ws, choice);
  expect(second.repos[0]).toMatchObject({ pushed: true, prUrl: expect.any(String) });
  expect(await pushes()).toEqual(['api', 'web']);
  expect(await prs()).toHaveLength(2);
});
