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
import { compareWithBase } from '../../utils/multi-git.js';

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
if (args[1] === 'list' && fs.existsSync(path.join(root, 'no-gh-answer'))) { console.error('HTTP 502'); process.exit(1); }
if (args[1] === 'list') {
  console.log(JSON.stringify(all.filter((pr) => pr.repo === repo && pr.head === value('--head') && pr.base === value('--base'))));
} else if (args[1] === 'create') {
  const headRefOid = execFileSync('git', ['rev-parse', 'HEAD']).toString().trim();
  const url = 'https://github.com/o/' + repo + '/pull/' + (all.length + 1);
  fs.writeFileSync(file, JSON.stringify([...all, { repo, head: value('--head'), base: value('--base'), url, state: 'OPEN', headRefOid, isCrossRepository: false }]));
  if (fs.existsSync(path.join(root, 'lose-pr-answer'))) { fs.rmSync(path.join(root, 'lose-pr-answer')); console.error('connection reset'); process.exit(1); }
  console.log(url);
}
`;

/** `git` that notes every push that changed something, and can lose the answer after one arrived. */
const GIT = (real: string) => `#!/bin/sh
if [ "$1" = ls-remote ] && [ -f "$STAND_IN_ROOT/no-answer" ]; then echo "fatal: unable to access" >&2; exit 128; fi
if [ "$1" = push ]; then
  if [ -f "$STAND_IN_ROOT/commit-before-push" ]; then
    rm "$STAND_IN_ROOT/commit-before-push"; "${real}" -c user.name=Other -c user.email=other@example.com commit -q --allow-empty -m theirs
  fi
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

/** Someone else gets a commit into a repository's main branch. Nobody fetches it here. */
async function advanceBase(name: string) {
  const other = path.join(root, `${name}-other`);
  await git(root, 'clone', remote(name), other);
  await fs.writeFile(path.join(other, 'page.txt'), 'theirs\n');
  await git(other, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '-am', 'theirs');
  await git(other, 'push', 'origin', 'main');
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

it.skipIf(!posix)('refuses everywhere when a repository goes somewhere else than was shown, or left its branch', { timeout: 60_000 }, async () => {
  const first = await look();
  const elsewhere = path.join(root, 'elsewhere.git');
  await git(root, 'clone', '--bare', remote('api'), elsewhere);
  await git(work('api'), 'remote', 'set-url', '--push', 'origin', elsewhere);
  expect(await finishWorkspace(ws, { ...choice, reviewed: first.reviewed })).toMatchObject({ blocked: true, changedSince: ['api'] });
  // The next look shows the address that is pushed to, not the one that is read from.
  const second = await look();
  expect(second.preview.repos[0]!.remoteUrl).toBe(elsewhere);

  // The same content on another branch keeps its evidence, and still is not what was shown.
  await git(work('web'), 'switch', '-c', 'feat/other');
  expect(await finishWorkspace(ws, { ...choice, reviewed: second.reviewed })).toMatchObject({ blocked: true, changedSince: ['web'] });
  expect(await pushes()).toEqual([]);
  expect(await git(work('api'), 'log', '--format=%s')).toBe('initial');
});

it.skipIf(!posix)('does not push a commit that holds other content than was looked at', { timeout: 60_000 }, async () => {
  // A secret beside the work is seen, stays out of the commit, and stops nothing.
  await fs.writeFile(path.join(work('api'), '.env'), 'TOKEN=1\n');
  await verifyWorkspace(ws, { allowDirty: true });
  const { reviewed } = await look();
  // The edit arrives between the check and the commit.
  const hook = path.join(root, 'hosts', 'web', '.git', 'hooks', 'pre-commit');
  await fs.mkdir(path.dirname(hook), { recursive: true });
  await fs.writeFile(hook, '#!/bin/sh\necho late > page.txt\ngit add page.txt\n', { mode: 0o755 });
  const { repos } = await finishWorkspace(ws, { ...choice, reviewed });
  expect(repos).toMatchObject([
    { name: 'api', committed: true, pushed: true },
    { name: 'web', committed: true, pushed: false, error: expect.stringContaining('no longer what you looked at') },
  ]);
  expect(await pushes()).toEqual(['api']);
  expect(await git(remote('api'), 'ls-tree', '--name-only', 'feat/two')).toBe('page.txt');
  expect(await git(work('api'), 'rev-parse', '--abbrev-ref', '@{upstream}')).toBe('origin/feat/two');
});

it.skipIf(!posix)('takes only a pull request into the same base that is open or merged, and says when GitHub gives no answer', { timeout: 60_000 }, async () => {
  await fs.writeFile(path.join(root, 'no-gh-answer'), '');
  const unknown = (await look()).preview.repos[0]!;
  expect(unknown.prError).toContain('502');
  expect(unknown.wouldOpenPr).toBeUndefined();
  await fs.rm(path.join(root, 'no-gh-answer'));

  await finishWorkspace(ws, { message: 'feat: two' });
  const pr = async (repo: string, state: string, base: string) =>
    ({ repo, head: 'feat/two', base, state, headRefOid: await git(work(repo), 'rev-parse', 'HEAD'), isCrossRepository: false });
  await fs.writeFile(path.join(root, 'prs.json'), JSON.stringify([
    { ...await pr('api', 'CLOSED', 'main'), url: 'https://github.com/o/api/pull/1' },
    { ...await pr('web', 'OPEN', 'release'), url: 'https://github.com/o/web/pull/2' },
  ]));
  const { preview, reviewed } = await look();
  expect(preview.repos.map((repo) => repo.wouldOpenPr)).toEqual([true, true]);
  const made = await finishWorkspace(ws, { ...choice, reviewed });
  expect(made.repos.map((repo) => repo.prUrl)).toEqual(['https://github.com/o/api/pull/3', 'https://github.com/o/web/pull/4']);

  await fs.writeFile(path.join(root, 'prs.json'), JSON.stringify((await prs()).map((one: { state: string }) => (one.state === 'OPEN' ? { ...one, state: 'MERGED' } : one))));
  expect((await look()).preview.repos.map((repo) => repo.prUrl)).toEqual(['https://github.com/o/api/pull/3', 'https://github.com/o/web/pull/4']);
});

it.skipIf(!posix)('still knows the base commit when a shallow clone cannot tell which files both sides changed', { timeout: 60_000 }, async () => {
  const shallow = path.join(root, 'shallow');
  await git(root, 'clone', '--depth', '1', `file://${remote('api')}`, shallow);
  await advanceBase('api');
  await git(shallow, '-c', 'user.name=Me', '-c', 'user.email=me@example.com', 'commit', '--allow-empty', '-m', 'mine');
  await git(shallow, 'fetch', '--depth', '1', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const compared = await compareWithBase(shallow, 'main');
  expect(compared?.baseSha).toBe(await git(remote('api'), 'rev-parse', 'main'));
  expect(compared?.behind).toBeGreaterThan(0);
  expect(compared?.files).toBeUndefined();
});

/** `api` is pushed to two addresses. The second refuses until its hook is taken away. */
async function secondAddress() {
  const second = path.join(root, 'second.git');
  await git(root, 'clone', '--bare', remote('api'), second);
  await fs.mkdir(path.join(second, 'hooks'), { recursive: true });
  await fs.writeFile(path.join(second, 'hooks', 'pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await git(work('api'), 'remote', 'set-url', '--push', 'origin', remote('api'));
  await git(work('api'), 'remote', 'set-url', '--add', '--push', 'origin', second);
  return second;
}

it.skipIf(!posix)('shows every push address, and is done only when all have the work', { timeout: 60_000 }, async () => {
  const second = await secondAddress();
  const first = await look();
  expect(first.preview.repos[0]).toMatchObject({ wouldPush: true, pushUrls: [remote('api'), second] });
  expect(first.preview.repos[1]!.pushUrls).toBeUndefined();

  const partly = await finishWorkspace(ws, { ...choice, reviewed: first.reviewed });
  expect(partly.repos[0]).toMatchObject({ committed: true, pushed: false, error: expect.stringContaining('1 of 2 addresses have it') });
  expect(partly.repos[0]!.pushUnknown).toBeUndefined();
  expect(partly.safeToCleanup).toBe(false);

  await fs.rm(path.join(second, 'hooks', 'pre-receive'));
  const again = await look();
  expect(again.preview.repos[0]).toMatchObject({ wouldCommit: false, wouldPush: true });
  const done = await finishWorkspace(ws, { ...choice, reviewed: again.reviewed });
  expect(done).toMatchObject({ safeToCleanup: true });
  expect(done.repos[0]).toMatchObject({ pushed: true, prUrl: expect.any(String) });
  const head = await git(work('api'), 'rev-parse', 'HEAD');
  expect([await remoteHead('api'), await git(second, 'rev-parse', 'feat/two')]).toEqual([head, head]);
  expect((await look()).preview.repos[0]).toMatchObject({ wouldPush: false });
});

it.skipIf(!posix)('does not push to an address that was put in place while the repository before it was sent', { timeout: 60_000 }, async () => {
  const elsewhere = path.join(root, 'elsewhere.git');
  await git(root, 'clone', '--bare', remote('web'), elsewhere);
  await fs.writeFile(path.join(remote('api'), 'hooks', 'post-receive'),
    `#!/bin/sh\nunset GIT_DIR\ngit -C "${work('web')}" remote set-url --push origin "${elsewhere}"\n`, { mode: 0o755 });
  const report = await finishWorkspace(ws, { ...choice, reviewed: (await look()).reviewed });
  expect(report.repos[0]).toMatchObject({ pushed: true });
  expect(report.repos[1]).toMatchObject({ pushed: false, error: expect.stringContaining('no longer pushed to where you looked') });
  for (const place of [elsewhere, remote('web')]) expect(await git(place, 'branch', '--list', 'feat/two')).toBe('');
});

it.skipIf(!posix)('opens no pull request for commits of someone else on the branch, nor without a push', { timeout: 60_000 }, async () => {
  // Pushed, but no pull request yet.
  await finishWorkspace(ws, { message: 'feat: two' });
  expect(await finishWorkspace(ws, { createPrs: true, skipPush: true })).toMatchObject({ ghUsed: false });
  expect(await prs()).toEqual([]);

  // Someone else adds to api's branch at the remote. Nobody fetches it here.
  const other = path.join(root, 'api-other');
  await git(root, 'clone', '-b', 'feat/two', remote('api'), other);
  await git(other, '-c', 'user.name=Other', '-c', 'user.email=other@example.com', 'commit', '--allow-empty', '-m', 'theirs');
  await git(other, 'push', 'origin', 'feat/two');

  const { preview, reviewed } = await look();
  expect(preview.repos).toMatchObject([{ prError: expect.stringContaining('not on the commit you have here') }, { wouldOpenPr: true }]);
  expect(preview.repos[0]!.wouldOpenPr).toBeUndefined();
  const report = await finishWorkspace(ws, { ...choice, reviewed });
  expect(report.repos).toMatchObject([{ prError: expect.stringContaining('not on the commit you have here') }, { prUrl: expect.any(String) }]);
  expect((await prs()).map((pr) => pr.repo)).toEqual(['web']);
});

it.skipIf(!posix)('sends a commit with bytecode that was there when it was looked at', { timeout: 60_000 }, async () => {
  await fs.mkdir(path.join(work('api'), '__pycache__'));
  await fs.writeFile(path.join(work('api'), '__pycache__', 'page.pyc'), 'compiled');
  const report = await finishWorkspace(ws, { ...choice, reviewed: (await look()).reviewed });
  expect(report.repos[0]).toMatchObject({ committed: true, pushed: true });
  expect(await git(remote('api'), 'ls-tree', '-r', '--name-only', 'feat/two')).toContain('__pycache__/page.pyc');
});

it.skipIf(!posix)('sends one commit without a preview too, when someone commits meanwhile and the answer is lost', { timeout: 60_000 }, async () => {
  await fs.writeFile(path.join(root, 'commit-before-push'), '');
  await fs.writeFile(path.join(root, 'lose-push-answer'), '');
  const report = await finishWorkspace(ws, choice);
  expect(report.repos[0]).toMatchObject({ pushed: true, prUrl: expect.any(String) });
  expect(await git(work('api'), 'log', '-1', '--format=%s')).toBe('theirs');
  expect(await remoteHead('api')).toBe(await git(work('api'), 'rev-parse', 'HEAD^'));
  expect(await pushes()).toEqual(['api', 'web']);
  // Their commit is not sent yet.
  expect(report.safeToCleanup).toBe(false);
});

it.skipIf(!posix)('opens a pull request where the base branch is not known here', { timeout: 60_000 }, async () => {
  await finishWorkspace(ws, { message: 'feat: two' });
  await git(work('api'), 'update-ref', '-d', 'refs/remotes/origin/main');
  expect(await compareWithBase(work('api'), 'main')).toBeNull();
  const report = await finishWorkspace(ws, { createPrs: true });
  expect(report.repos[0]).toMatchObject({ pushed: false, prUrl: expect.any(String) });
  expect(report.repos[0]!.prError).toBeUndefined();
});

it.skipIf(!posix)('never shows the name or password in an address', { timeout: 60_000 }, async () => {
  await git(work('api'), 'remote', 'set-url', 'origin', 'https://me:secret@git.example.invalid/o/api.git');
  await git(work('api'), 'remote', 'set-url', '--push', 'origin', 'https://me:secret@git.example.invalid/o/api.git');
  await git(work('api'), 'remote', 'set-url', '--add', '--push', 'origin', 'https://token@git.example.invalid/o/copy.git');
  const { preview } = await look();
  expect(preview.repos[0]).toMatchObject({
    remoteUrl: 'https://***@git.example.invalid/o/api.git',
    pushUrls: ['https://***@git.example.invalid/o/api.git', 'https://***@git.example.invalid/o/copy.git'],
  });
  expect(preview.preflight.repos[0]!.remoteUrl).toBe('https://***@git.example.invalid/o/api.git');
  expect(JSON.stringify(preview)).not.toMatch(/secret|token@/);
});
