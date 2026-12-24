import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerWorkGuidanceRoutes } from '../../http/work-guidance-routes.js';
import { gitLimit, recentRepositoryDocuments, searchRepositoryDocuments } from './repository-documents.js';

describe('repository documents', () => {
  let temp: string;
  let workspace: string;
  let repo: string;
  const git = (...args: string[]) => execFileSync('git', args, { cwd: repo, stdio: 'pipe' });
  const put = async (name: string, content = '# Migration guide\n\nUpgrade instructions.') => {
    const file = path.join(repo, name);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
    return file;
  };
  const manifest = (...repos: string[]) => fs.writeFile(path.join(workspace, 'contextspace.json'), JSON.stringify({ mode: 'in-place', repos }));
  beforeEach(async () => {
    temp = await fs.mkdtemp(path.join(os.tmpdir(), 'repository-documents-'));
    workspace = path.join(temp, 'workspace');
    repo = path.join(temp, 'ledger-sdk');
    await fs.mkdir(workspace);
    await fs.mkdir(repo);
    git('init');
    expect(git('rev-parse', '--git-dir').toString().trim()).toBe('.git');
    await manifest(repo);
  });
  afterEach(async () => {
    gitLimit.ms = 10_000;
    vi.unstubAllEnvs();
    await fs.rm(temp, { recursive: true, force: true });
  });

  async function hangGit() {
    const hungRepo = path.join(temp, 'hung-repo');
    const bin = path.join(temp, 'bin');
    const pidFile = path.join(hungRepo, 'git.pid');
    await fs.mkdir(hungRepo);
    await fs.mkdir(bin);
    await manifest(hungRepo, repo);
    await fs.writeFile(path.join(bin, 'git'), [
      '#!/bin/sh',
      // Compare physical paths: on macOS the temp dir (/var/folders) is a symlink to /private/var/folders.
      'if [ "$(pwd -P)" = "$OAP_TEST_HUNG_REPO" ]; then',
      '  echo "$$" > git.pid',
      '  exec sleep 12',
      'fi',
      'PATH="$OAP_TEST_ORIGINAL_PATH" exec git "$@"',
    ].join('\n'), { mode: 0o755 });
    vi.stubEnv('OAP_TEST_HUNG_REPO', await fs.realpath(hungRepo));
    vi.stubEnv('OAP_TEST_ORIGINAL_PATH', process.env.PATH);
    vi.stubEnv('PATH', `${bin}${path.delimiter}${process.env.PATH}`);
    return async () => Number(await fs.readFile(pidFile, 'utf8'));
  }

  function isRunning(pid: number) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return false;
      throw error;
    }
  }

  const listingRoutes = ['repo-search?q=migration', 'repo-recent'];

  it.skipIf(process.platform === 'win32').each(listingRoutes)('times out a hung Git call for %s and keeps healthy results', async endpoint => {
    await put('docs/MIGRATION.md');
    const gitPid = await hangGit();
    gitLimit.ms = 2_000;
    const app = new Hono();
    registerWorkGuidanceRoutes(app, async () => workspace);
    const response = await app.request(`/api/workspace/demo/documents/${endpoint}`);
    expect(await response.json()).toMatchObject({
      incomplete: true,
      items: [{ repo: 'ledger-sdk', path: 'docs/MIGRATION.md' }],
    });
    expect(isRunning(await gitPid())).toBe(false);
  });

  it.skipIf(process.platform === 'win32').each(listingRoutes)('stops the Git process when the %s request is aborted', async endpoint => {
    const gitPid = await hangGit();
    const app = new Hono();
    registerWorkGuidanceRoutes(app, async () => workspace);
    const controller = new AbortController();
    const request = app.request(`/api/workspace/demo/documents/${endpoint}`, { signal: controller.signal });
    let pid: number | undefined;
    try {
      await expect.poll(async () => { pid = await gitPid(); return isRunning(pid); }).toBe(true);
      controller.abort();
      await expect.poll(() => isRunning(pid!), { timeout: 2_000 }).toBe(false);
    } finally {
      if (pid && isRunning(pid)) process.kill(pid, 'SIGTERM');
      await request;
    }
  });

  it('matches every term across the qualified path and title, regardless of case', async () => {
    await put('docs/MIGRATION.md', '# Migrating to ledger-sdk 0.11');
    await put('docs/NOTES.md', '# Release notes');
    await put('src/MIGRATION.ts');
    for (const query of ['migration', 'migration migrating', 'migrating ledger-sdk', 'MIGRATION.md']) {
      const result = await searchRepositoryDocuments(workspace, query);
      expect(result).toMatchObject({
        items: [{ path: 'docs/MIGRATION.md', repo: 'ledger-sdk', title: 'Migrating to ledger-sdk 0.11' }],
        truncated: false, incomplete: false,
      });
    }
    expect((await searchRepositoryDocuments(workspace, 'migration missing')).items).toEqual([]);
    expect((await searchRepositoryDocuments(workspace, 'migration guide')).items).toEqual([]);
    expect((await searchRepositoryDocuments(workspace, 'guide')).items).toEqual([]);
  });

  it('pins a repository-qualified or absolute exact match before other hits', async () => {
    const file = await put('docs/MIGRATION.md');
    await put('elsewhere.md', '# ledger-sdk/docs/MIGRATION.md');
    const exact = { repo: 'ledger-sdk', repoPath: repo, path: 'docs/MIGRATION.md', exact: true };
    expect((await searchRepositoryDocuments(workspace, 'ledger-sdk/docs/MIGRATION.md')).items.map(item => item.exact)).toEqual([true, false]);
    expect((await searchRepositoryDocuments(workspace, file)).items).toMatchObject([exact]);
  });

  it('finds a repository document by a word in its displayed summary', async () => {
    await put('docs/MIGRATION.md', '# Migrating to ledger-sdk 0.11\n\nInvoices take an optional currency.');
    await put('docs/NOTES.md', '# Release notes\n\nInvoices can be voided.');
    const app = new Hono();
    registerWorkGuidanceRoutes(app, async () => workspace);
    const response = await app.request('/api/workspace/demo/documents/repo-search?q=currency');
    expect(await response.json()).toMatchObject({
      items: [{ path: 'docs/MIGRATION.md', title: 'Migrating to ledger-sdk 0.11' }],
      incomplete: false,
    });
  });

  it('caps search results and reports whether another result exists', async () => {
    await Promise.all(Array.from({ length: 30 }, (_, i) => put(`docs/guide-${i}.md`)));
    const atLimit = await searchRepositoryDocuments(workspace, 'guide');
    expect(atLimit.items).toHaveLength(30);
    expect(atLimit.truncated).toBe(false);
    await put('docs/guide-extra.md');
    const result = await searchRepositoryDocuments(workspace, 'guide');
    expect(result.items).toHaveLength(30);
    expect(result.truncated).toBe(true);
  });

  it('excludes ignored paths even for an exact match', async () => {
    await put('.gitignore', 'vendor/\n');
    await put('vendor/MIGRATION.md');
    expect((await searchRepositoryDocuments(workspace, 'ledger-sdk/vendor/MIGRATION.md')).items).toEqual([]);
    expect((await recentRepositoryDocuments(workspace)).items).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('refuses symlinks to files outside the repository', async () => {
    const outside = path.join(temp, 'external.md');
    await fs.writeFile(outside, '# Outside repository');
    await fs.symlink(outside, path.join(repo, 'escape.md'));
    expect((await searchRepositoryDocuments(workspace, 'escape')).items).toEqual([]);
    expect((await searchRepositoryDocuments(workspace, 'ledger-sdk/escape.md')).items).toEqual([]);
    expect((await recentRepositoryDocuments(workspace)).items).toEqual([]);
  });

  it('keeps results from available repositories and reports a failed listing', async () => {
    await put('docs/MIGRATION.md');
    await manifest(repo, path.join(temp, 'missing-repo'));
    const result = await searchRepositoryDocuments(workspace, 'migration');
    expect(result.items).toMatchObject([{ path: 'docs/MIGRATION.md' }]);
    expect(result.incomplete).toBe(true);
  });

  it('reads recent untracked, staged and modified docs newest first and caps the list', async () => {
    const staged = await put('staged.md');
    const modified = await put('modified.md');
    git('add', '--', 'staged.md', 'modified.md');
    await fs.appendFile(modified, '\nChanged after staging.');
    const untracked = await put('docs/untracked.md');
    for (const [file, time] of [[staged, 1000], [modified, 2000], [untracked, 3000]] as const) {
      await fs.utimes(file, time, time);
    }
    await put('image.png');
    await put('code.ts');
    await put('test.log');
    expect((await recentRepositoryDocuments(workspace)).items.map(item => item.path))
      .toEqual(['docs/untracked.md', 'modified.md', 'staged.md']);
    await Promise.all(Array.from({ length: 12 }, (_, i) => put(`docs/guide-${i}.md`)));
    expect((await recentRepositoryDocuments(workspace)).items).toHaveLength(10);
  });

  it('serves search, recent changes and the repository preview without using the workspace file', async () => {
    await put('docs/MIGRATION.md');
    await fs.mkdir(path.join(workspace, 'docs'));
    await fs.writeFile(path.join(workspace, 'docs/MIGRATION.md'), '# Workspace notes');
    const app = new Hono();
    registerWorkGuidanceRoutes(app, async id => id === 'demo' ? workspace : null);
    const base = '/api/workspace/demo/documents';
    const search = await app.request(`${base}/repo-search?q=ledger-sdk/docs/MIGRATION.md`);
    expect(search.status).toBe(200);
    expect(search.headers.get('Cache-Control')).toBe('no-store');
    expect(await search.json()).toMatchObject({ items: [{ path: 'docs/MIGRATION.md', exact: true }] });
    const recent = await app.request(`${base}/repo-recent`);
    expect(recent.status).toBe(200);
    expect(await recent.json()).toMatchObject({ items: [{ path: 'docs/MIGRATION.md', repo: 'ledger-sdk' }] });
    expect(await (await app.request(`${base}/preview?name=docs/MIGRATION.md&repo=ledger-sdk`)).json())
      .toMatchObject({ content: expect.stringContaining('# Migration guide'), editable: false });
    expect(await (await app.request(`${base}/preview?name=docs/MIGRATION.md`)).json())
      .toMatchObject({ content: '# Workspace notes', editable: true });
  });
});
