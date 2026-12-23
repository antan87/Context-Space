import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execa } from 'execa';

import {
  WORKTREE_SKILL_COPY_MARKER,
  syncWorktreeSkills,
  syncWorkspaceWorktreeSkills,
} from './worktree-skills.js';
import { gitCallsDuring } from '../../test-support/git-calls.js';
import { saveFeatureConfig } from './workspace.js';
import { createWorkspace, addRepoToWorkspace } from '../../workspaces/create.js';
import { refreshWorkspace } from '../../workspaces/refresh.js';
import { isolateWorkspaceRepo } from '../../workspaces/isolate.js';
import { closeAppDb } from '../database/workspace-db-app.js';
import { generateContextFiles } from '../../generators/index.js';
import { saveSkill, saveWorkspaceSkillsConfig } from '../../resources/skills-catalog.js';
import { readRegularFile } from '../../utils/fs-safety.js';
import type { Feature, RepoSelection } from '../../types.js';

interface CopyMarker {
  source: string;
  hash: string;
}

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execa('git', args, { cwd });
  return stdout;
}

async function initGitRepo(repoDir: string, initialFiles: Record<string, string> = {}): Promise<void> {
  await fs.mkdir(repoDir, { recursive: true });
  await git(repoDir, 'init', '-b', 'main');
  await git(repoDir, 'config', 'user.name', 'Test User');
  await git(repoDir, 'config', 'user.email', 'test@example.com');
  await fs.writeFile(path.join(repoDir, 'README.md'), '# Repo\n', 'utf8');
  for (const [rel, content] of Object.entries(initialFiles)) {
    const full = path.join(repoDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content, 'utf8');
  }
  await git(repoDir, 'add', '.');
  await git(repoDir, 'commit', '-m', 'Initial commit');
}

async function addSkillDir(
  baseDir: string,
  folder: '.agents/skills' | '.claude/skills',
  name: string,
  body = `# ${name}\n`,
  extraFiles: Record<string, { content: string; mode?: number }> = {},
): Promise<string> {
  const dir = path.join(baseDir, ...folder.split('/'), name);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(
    path.join(dir, 'SKILL.md'),
    `---\nname: ${name}\ndescription: Test skill ${name}\n---\n${body}`,
    'utf8',
  );
  for (const [rel, spec] of Object.entries(extraFiles)) {
    const full = path.join(dir, ...rel.split('/'));
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, spec.content, 'utf8');
    if (spec.mode !== undefined && process.platform !== 'win32') {
      await fs.chmod(full, spec.mode);
    }
  }
  return dir;
}

async function assertManagedCopy(copyPath: string, expectedSourcePath: string): Promise<CopyMarker> {
  const stat = await fs.lstat(copyPath);
  expect(stat.isSymbolicLink()).toBe(false);
  expect(stat.isDirectory()).toBe(true);

  const plainText = async (name: string) => (await readRegularFile(path.join(copyPath, name)))?.bytes.toString('utf8') ?? '';
  expect((await plainText('.gitignore')).trim()).toBe('*');

  const marker = JSON.parse(await plainText(WORKTREE_SKILL_COPY_MARKER)) as CopyMarker;
  expect(typeof marker.source).toBe('string');
  expect(typeof marker.hash).toBe('string');
  expect(marker.hash.length).toBeGreaterThan(0);
  expect(await fs.realpath(marker.source)).toBe(await fs.realpath(expectedSourcePath));
  return marker;
}

describe('worktree skill copying', { timeout: 30_000 }, () => {
  let root: string;
  let workspaceDir: string;
  let sourceRepo: string;
  let worktreeRepo: string;
  let excludePath: string;

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-worktree-skills-'));
    workspaceDir = path.join(root, 'workspace');
    sourceRepo = path.join(root, 'source-repo');
    worktreeRepo = path.join(workspaceDir, 'source-repo');
    await fs.mkdir(workspaceDir, { recursive: true });
    await initGitRepo(sourceRepo, {
      '.agents/skills/ccc/SKILL.md': '---\nname: ccc\ndescription: Repo own skill\n---\n# Repo CCC\n',
    });
    excludePath = path.join(sourceRepo, '.git', 'info', 'exclude');
    await fs.writeFile(excludePath, '# user exclude comment\r\n*.custom-keep\n', 'utf8');
    await git(sourceRepo, 'worktree', 'add', '-b', 'feat/test-wt', worktreeRepo);
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await closeAppDb(); // Refresh can cache a SQLite connection that keeps the fixture open on Windows.
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it('copies skills with per-folder .gitignore and keeps git status empty in worktree and main checkout', async () => {
    const agentsSkill = await addSkillDir(
      workspaceDir,
      '.agents/skills',
      'alpha-skill',
      '# Alpha\n',
      {
        'scripts/run.sh': { content: '#!/bin/sh\necho hi\n', mode: 0o755 },
        'references/notes.md': { content: 'Some notes\n' },
      },
    );
    const claudeSkill = await addSkillDir(workspaceDir, '.claude/skills', 'alpha-skill');
    const claudeOnly = await addSkillDir(workspaceDir, '.claude/skills', 'claude-only');

    const result = await syncWorktreeSkills(workspaceDir, worktreeRepo);

    for (const [copyPath, expectedSource] of [
      [path.join(worktreeRepo, '.agents', 'skills', 'alpha-skill'), agentsSkill],
      [path.join(worktreeRepo, '.claude', 'skills', 'alpha-skill'), claudeSkill],
      [path.join(worktreeRepo, '.claude', 'skills', 'claude-only'), claudeOnly],
    ] as const) {
      await assertManagedCopy(copyPath, expectedSource);
      expect(await fs.readFile(path.join(copyPath, 'SKILL.md'), 'utf8')).toContain('Test skill');
    }

    const copiedScript = path.join(worktreeRepo, '.agents', 'skills', 'alpha-skill', 'scripts', 'run.sh');
    expect(await fs.readFile(copiedScript, 'utf8')).toBe('#!/bin/sh\necho hi\n');
    if (process.platform !== 'win32') {
      expect((await fs.stat(copiedScript)).mode & 0o111).not.toBe(0);
    }

    expect(result.copied.sort()).toEqual([
      '.agents/skills/alpha-skill',
      '.claude/skills/alpha-skill',
      '.claude/skills/claude-only',
    ]);
    expect(result.warnings).toEqual([]);
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
    expect((await git(sourceRepo, 'status', '--porcelain')).trim()).toBe('');
  });

  it('leaves info/exclude byte-for-byte unchanged across create, update, and remove', async () => {
    const excludeBefore = await fs.readFile(excludePath);
    await addSkillDir(workspaceDir, '.agents/skills', 'alpha-skill', '# v1\n');
    await addSkillDir(workspaceDir, '.claude/skills', 'alpha-skill', '# v1\n');

    await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect((await fs.readFile(excludePath)).equals(excludeBefore)).toBe(true);

    await addSkillDir(workspaceDir, '.agents/skills', 'alpha-skill', '# v2\n');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect((await fs.readFile(excludePath)).equals(excludeBefore)).toBe(true);

    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'alpha-skill'), { recursive: true, force: true });
    await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect((await fs.readFile(excludePath)).equals(excludeBefore)).toBe(true);
  });

  it('keeps a user new skill in the same folder visible to Git in both worktree and main checkout', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'ws-skill');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    // User adds a new skill beside the copied skill in the worktree
    await addSkillDir(worktreeRepo, '.agents/skills', 'user-new-skill');
    const wtStatus = await git(worktreeRepo, 'status', '--porcelain', '-uall');
    expect(wtStatus).toContain('.agents/skills/user-new-skill/SKILL.md');
    expect(wtStatus).not.toContain('ws-skill');

    // User adds a skill with the SAME name in their own main checkout
    await addSkillDir(sourceRepo, '.agents/skills', 'ws-skill', '# User own version\n');
    const mainStatus = await git(sourceRepo, 'status', '--porcelain', '-uall');
    expect(mainStatus).toContain('.agents/skills/ws-skill/SKILL.md');
  });

  it('leaves an edited copy alone and reports a warning on both update and source removal', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'editable-skill', '# v1\n');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    const copyDir = path.join(worktreeRepo, '.agents', 'skills', 'editable-skill');
    const copySkillMd = path.join(copyDir, 'SKILL.md');
    await fs.writeFile(copySkillMd, '# Local user edit\n', 'utf8');

    // Source changes: edited copy must NOT be overwritten
    await addSkillDir(workspaceDir, '.agents/skills', 'editable-skill', '# v2 from workspace\n');
    const updateRes = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(await fs.readFile(copySkillMd, 'utf8')).toBe('# Local user edit\n');
    expect(updateRes.updated).toEqual([]);
    expect(updateRes.skipped).toContain('.agents/skills/editable-skill');
    expect(updateRes.warnings.length).toBeGreaterThan(0);

    // Source removed: edited copy must NOT be deleted
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'editable-skill'), { recursive: true, force: true });
    const removeRes = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(await fs.readFile(copySkillMd, 'utf8')).toBe('# Local user edit\n');
    expect(removeRes.removed).toEqual([]);
    expect(removeRes.warnings.length).toBeGreaterThan(0);
  });

  it('never deletes or overwrites a repo-owned skill containing a hand-copied marker', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'seed-skill', '# Seed\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'hand-owned', '# Workspace version\n');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    // Take the real marker generated for hand-owned and plant it into a repo-owned skill
    const generatedMarker = await fs.readFile(
      path.join(worktreeRepo, '.agents', 'skills', 'hand-owned', WORKTREE_SKILL_COPY_MARKER),
      'utf8',
    );
    await fs.rm(path.join(worktreeRepo, '.agents', 'skills', 'hand-owned'), { recursive: true, force: true });
    const repoOwnedDir = await addSkillDir(worktreeRepo, '.agents/skills', 'hand-owned', '# Precious hand-maintained skill\n');
    await fs.writeFile(path.join(repoOwnedDir, WORKTREE_SKILL_COPY_MARKER), generatedMarker, 'utf8');

    // Also plant seed-skill's marker into an unrelated repo-owned skill name
    const seedMarker = await fs.readFile(
      path.join(worktreeRepo, '.agents', 'skills', 'seed-skill', WORKTREE_SKILL_COPY_MARKER),
      'utf8',
    );
    const otherOwnedDir = await addSkillDir(worktreeRepo, '.agents/skills', 'other-owned', '# Other hand-maintained skill\n');
    await fs.writeFile(path.join(otherOwnedDir, WORKTREE_SKILL_COPY_MARKER), seedMarker, 'utf8');

    // Disable both workspace skills and sync: neither repo-owned skill may be deleted
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'hand-owned'), { recursive: true, force: true });
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'seed-skill'), { recursive: true, force: true });

    const res = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(res.removed).toEqual(['.agents/skills/seed-skill']);
    expect(await fs.readFile(path.join(repoOwnedDir, 'SKILL.md'), 'utf8')).toContain('Precious hand-maintained skill');
    expect(await fs.readFile(path.join(otherOwnedDir, 'SKILL.md'), 'utf8')).toContain('Other hand-maintained skill');
    expect(res.warnings.length).toBeGreaterThan(0);
  });

  it('never touches a Git-tracked folder, even if it also contains a matching marker', async () => {
    // 1. Tracked repo-owned skill without marker (ccc) wins over same-name workspace skill
    await addSkillDir(workspaceDir, '.agents/skills', 'ccc', '# Workspace CCC\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'tracked-copy', '# Initial tracked\n');

    const first = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(first.skipped).toContain('.agents/skills/ccc');
    expect(await fs.readFile(path.join(worktreeRepo, '.agents', 'skills', 'ccc', 'SKILL.md'), 'utf8')).toContain('# Repo CCC');
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', 'skills', 'ccc', WORKTREE_SKILL_COPY_MARKER))).rejects.toThrow();

    // 2. Force-track a generated copy (contents still match marker hash!)
    await git(worktreeRepo, 'add', '-f', '.agents/skills/tracked-copy/SKILL.md');

    // Source changes: tracked folder must not be updated
    await addSkillDir(workspaceDir, '.agents/skills', 'tracked-copy', '# Updated workspace\n');
    const second = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(second.updated).toEqual([]);
    expect(second.skipped).toContain('.agents/skills/tracked-copy');
    expect(second.warnings.length).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(worktreeRepo, '.agents', 'skills', 'tracked-copy', 'SKILL.md'), 'utf8')).toContain('# Initial tracked');

    // Source removed: tracked folder must not be deleted
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'tracked-copy'), { recursive: true, force: true });
    const third = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(third.removed).toEqual([]);
    expect(third.warnings.length).toBeGreaterThan(0);
    expect(await fs.readFile(path.join(worktreeRepo, '.agents', 'skills', 'tracked-copy', 'SKILL.md'), 'utf8')).toContain('# Initial tracked');
  });

  it('updates a copy when the source changes and rolls back if the swap fails', async () => {
    const skillDir = await addSkillDir(workspaceDir, '.agents/skills', 'evolving-skill', '# v1\n', {
      'references/old.md': { content: 'old\n' },
    });
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    const copyDir = path.join(worktreeRepo, '.agents', 'skills', 'evolving-skill');
    const markerV1 = await assertManagedCopy(copyDir, skillDir);

    // Edit source: update SKILL.md, remove old.md, add new.md
    await fs.writeFile(path.join(skillDir, 'SKILL.md'), '---\nname: evolving-skill\n---\n# v2\n', 'utf8');
    await fs.rm(path.join(skillDir, 'references', 'old.md'));
    await fs.writeFile(path.join(skillDir, 'references', 'new.md'), 'new\n', 'utf8');

    // Fault-inject swap failure: old copy must be restored intact without aborting sync
    const realRename = fs.rename;
    const failSwap: typeof fs.rename = async (oldPath, newPath) => {
      if (String(newPath) === copyDir && path.basename(String(oldPath)).startsWith('new-')) {
        throw Object.assign(new Error('Simulated swap failure'), { code: 'EIO' });
      }
      return realRename(oldPath, newPath);
    };
    const failed = await syncWorktreeSkills(workspaceDir, worktreeRepo, { rename: failSwap });
    expect(failed.updated).toEqual([]);
    expect(failed.skipped).toEqual(['.agents/skills/evolving-skill']);
    expect(failed.warnings.some((w) => w.includes('Simulated swap failure'))).toBe(true);
    expect(await fs.readFile(path.join(copyDir, 'SKILL.md'), 'utf8')).toContain('# v1');

    // Now succeed cleanly
    const updated = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(updated.updated).toEqual(['.agents/skills/evolving-skill']);
    const markerV2 = await assertManagedCopy(copyDir, skillDir);
    expect(markerV2.hash).not.toBe(markerV1.hash);
    expect(await fs.readFile(path.join(copyDir, 'SKILL.md'), 'utf8')).toContain('# v2');
    expect(await fs.readFile(path.join(copyDir, 'references', 'new.md'), 'utf8')).toBe('new\n');
    await expect(fs.lstat(path.join(copyDir, 'references', 'old.md'))).rejects.toThrow();
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
  });

  it('cleans up copies whose workspace source is removed', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'keep-skill');
    await addSkillDir(workspaceDir, '.agents/skills', 'drop-skill');
    await addSkillDir(workspaceDir, '.claude/skills', 'drop-skill');

    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'drop-skill'), { recursive: true, force: true });
    await fs.rm(path.join(workspaceDir, '.claude', 'skills', 'drop-skill'), { recursive: true, force: true });

    const second = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(second.removed.sort()).toEqual([
      '.agents/skills/drop-skill',
      '.claude/skills/drop-skill',
    ]);
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', 'skills', 'drop-skill'))).rejects.toThrow();
    await expect(fs.lstat(path.join(worktreeRepo, '.claude', 'skills', 'drop-skill'))).rejects.toThrow();
    await assertManagedCopy(
      path.join(worktreeRepo, '.agents', 'skills', 'keep-skill'),
      path.join(workspaceDir, '.agents', 'skills', 'keep-skill'),
    );
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
  });

  it('clears only unfinished new copies from staging, keeping a person\'s file and an edit backup', async () => {
    const stagingDir = path.join(worktreeRepo, '.agents', '.contextspace-staging');
    const leftoverDir = path.join(stagingDir, 'new-aborted-skill-1a2b3c4d');
    const backupDir = path.join(stagingDir, 'old-edited-skill-5678');
    await fs.mkdir(backupDir, { recursive: true });
    await fs.writeFile(path.join(backupDir, 'SKILL.md'), '# my edit\n', 'utf8');
    await fs.mkdir(stagingDir, { recursive: true });
    await fs.writeFile(path.join(stagingDir, 'notes.md'), 'mine\n', 'utf8');
    await fs.writeFile(path.join(stagingDir, 'new-notes.md'), 'also mine\n', 'utf8');
    await fs.mkdir(leftoverDir, { recursive: true });
    await fs.writeFile(path.join(leftoverDir, '.gitignore'), '*\n', 'utf8');
    await fs.writeFile(path.join(leftoverDir, 'SKILL.md'), '# leftover\n', 'utf8');
    await fs.writeFile(path.join(stagingDir, '.gitignore'), '*\n', 'utf8');
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');

    await addSkillDir(workspaceDir, '.agents/skills', 'fresh-skill');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    await expect(fs.lstat(leftoverDir)).rejects.toThrow();
    expect(await fs.readFile(path.join(backupDir, 'SKILL.md'), 'utf8')).toBe('# my edit\n');
    expect(await fs.readFile(path.join(stagingDir, 'notes.md'), 'utf8')).toBe('mine\n');
    expect(await fs.readFile(path.join(stagingDir, 'new-notes.md'), 'utf8')).toBe('also mine\n');
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
    await assertManagedCopy(
      path.join(worktreeRepo, '.agents', 'skills', 'fresh-skill'),
      path.join(workspaceDir, '.agents', 'skills', 'fresh-skill'),
    );
  });

  it('keeps a staging .gitignore a person changed', async () => {
    const stagingDir = path.join(worktreeRepo, '.agents', '.contextspace-staging');
    await fs.mkdir(stagingDir, { recursive: true });
    await fs.writeFile(path.join(stagingDir, '.gitignore'), '*\n!mine.md\n', 'utf8');

    await addSkillDir(workspaceDir, '.agents/skills', 'edited-ignore-skill');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    expect(await fs.readFile(path.join(stagingDir, '.gitignore'), 'utf8')).toBe('*\n!mine.md\n');
  });

  it('never writes through a staging .gitignore that is a link', async () => {
    if (process.platform === 'win32') return;
    const stagingDir = path.join(worktreeRepo, '.agents', '.contextspace-staging');
    await fs.mkdir(stagingDir, { recursive: true });
    await fs.writeFile(path.join(stagingDir, 'notes.md'), 'mine\n', 'utf8');
    const target = path.join(root, 'outside-target.txt');
    await fs.writeFile(target, 'keep me\n', 'utf8');
    await fs.symlink(target, path.join(stagingDir, '.gitignore'));

    await addSkillDir(workspaceDir, '.agents/skills', 'linked-ignore-skill');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    expect(await fs.readFile(target, 'utf8')).toBe('keep me\n');
    expect(await fs.readFile(path.join(stagingDir, 'notes.md'), 'utf8')).toBe('mine\n');
  });

  it('never writes into a main checkout or a symlinked impostor destination', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'secret-skill');
    await addSkillDir(workspaceDir, '.claude/skills', 'secret-skill');

    // 1. Direct call against main checkout (git-dir === git-common-dir)
    const mainRes = await syncWorktreeSkills(workspaceDir, sourceRepo);
    expect(mainRes.copied).toEqual([]);
    await expect(fs.lstat(path.join(sourceRepo, '.agents', 'skills', 'secret-skill'))).rejects.toThrow();
    await expect(fs.lstat(path.join(sourceRepo, '.claude'))).rejects.toThrow();

    // 2. Direct call against a symlink pointing to a real linked worktree
    const otherWt = path.join(root, 'other-worktree');
    await git(sourceRepo, 'worktree', 'add', '-b', 'feat/other-wt', otherWt);
    const symlinkDest = path.join(root, 'impostor-link');
    await fs.symlink(otherWt, symlinkDest, process.platform === 'win32' ? 'junction' : 'dir');

    const linkRes = await syncWorktreeSkills(workspaceDir, symlinkDest);
    expect(linkRes.copied).toEqual([]);
    const trailingSlashRes = await syncWorktreeSkills(workspaceDir, `${symlinkDest}${path.sep}`);
    expect(trailingSlashRes.copied).toEqual([]);
    await expect(fs.lstat(path.join(otherWt, '.agents', 'skills', 'secret-skill'))).rejects.toThrow();

    // 3. Workspace-level sync where the recorded worktree path is replaced by a symlink to another worktree
    const impostorWs = path.join(root, 'impostor-ws');
    await fs.mkdir(impostorWs, { recursive: true });
    await addSkillDir(impostorWs, '.agents/skills', 'impostor-skill');
    await fs.symlink(otherWt, path.join(impostorWs, 'source-repo'), process.platform === 'win32' ? 'junction' : 'dir');

    const feature: Feature = {
      id: 'impostor-ws',
      mode: 'worktree',
      branchName: 'feat/impostor',
      description: 'Impostor symlink test',
      repos: [path.join(impostorWs, 'source-repo')],
      originalRepos: [sourceRepo],
      assistants: ['claude', 'codex'],
      workspacePath: impostorWs,
      createdAt: new Date().toISOString(),
    };
    await syncWorkspaceWorktreeSkills(impostorWs, feature);
    await expect(fs.lstat(path.join(otherWt, '.agents', 'skills', 'impostor-skill'))).rejects.toThrow();
    await expect(fs.lstat(path.join(sourceRepo, '.agents', 'skills', 'impostor-skill'))).rejects.toThrow();
  });

  it('copies into an isolated repo worktree inside an in-place workspace while leaving unisolated repos untouched', async () => {
    const isolatedSource = path.join(root, 'api');
    const unisolatedSource = path.join(root, 'web');
    await initGitRepo(isolatedSource);
    await initGitRepo(unisolatedSource);

    const apiExcludeBefore = await fs.readFile(path.join(isolatedSource, '.git', 'info', 'exclude'));
    const webExcludeBefore = await fs.readFile(path.join(unisolatedSource, '.git', 'info', 'exclude'));

    const ws = path.join(root, 'hybrid-ws');
    await fs.mkdir(ws, { recursive: true });
    await git(ws, 'init', '-b', 'main');
    await git(ws, 'config', 'user.name', 'Test User');
    await git(ws, 'config', 'user.email', 'test@example.com');
    const wsOnlySource = await addSkillDir(ws, '.agents/skills', 'workspace-only-skill');

    vi.stubEnv('CONTEXTSPACE_HOME', path.join(root, 'cs-home-hybrid'));

    const feature: Feature = {
      id: 'hybrid-ws',
      mode: 'in-place',
      branchName: 'hybrid-ws',
      description: 'In-place with one isolated repo',
      repos: [isolatedSource, unisolatedSource],
      originalRepos: [isolatedSource, unisolatedSource],
      assistants: ['claude', 'codex'],
      workspacePath: ws,
      createdAt: new Date().toISOString(),
    };
    await saveFeatureConfig(ws, feature);

    const isoResult = await isolateWorkspaceRepo(ws, 'api', { branchName: 'feat/api-isolated' });

    await assertManagedCopy(
      path.join(isoResult.worktreePath, '.agents', 'skills', 'workspace-only-skill'),
      wsOnlySource,
    );
    expect((await git(isoResult.worktreePath, 'status', '--porcelain')).trim()).toBe('');
    expect((await git(isolatedSource, 'status', '--porcelain')).trim()).toBe('');
    expect((await fs.readFile(path.join(isolatedSource, '.git', 'info', 'exclude'))).equals(apiExcludeBefore)).toBe(true);
    expect((await fs.readFile(path.join(unisolatedSource, '.git', 'info', 'exclude'))).equals(webExcludeBefore)).toBe(true);

    // Unisolated reference repo and isolated source checkout are untouched
    await expect(fs.lstat(path.join(unisolatedSource, '.agents'))).rejects.toThrow();
    await expect(fs.lstat(path.join(isolatedSource, '.agents'))).rejects.toThrow();
  });

  it('asks Git once per skill folder when every copy is up to date, however many skills there are', async () => {
    for (const name of ['one', 'two', 'three', 'four']) {
      await addSkillDir(workspaceDir, '.agents/skills', name);
      await addSkillDir(workspaceDir, '.claude/skills', name);
    }
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    const calls = await gitCallsDuring(async () => {
      expect((await syncWorktreeSkills(workspaceDir, worktreeRepo)).unchanged).toHaveLength(8);
    });

    expect(calls).toEqual(['rev-parse', 'ls-files', 'ls-files']);
  });

  it('asks Git again before it replaces or removes a copy, so a copy added to Git meanwhile stays', async () => {
    const source = await addSkillDir(workspaceDir, '.agents/skills', 'changed');
    const gone = await addSkillDir(workspaceDir, '.agents/skills', 'removed');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);
    await fs.writeFile(path.join(source, 'SKILL.md'), '# Newer\n');
    await fs.rm(gone, { recursive: true });
    const copies = ['changed', 'removed'].map((name) => path.join(worktreeRepo, '.agents', 'skills', name, 'SKILL.md'));
    const before = await Promise.all(copies.map((copy) => fs.readFile(copy, 'utf8')));

    // The first move of either copy happens after the sync looked at all of them; Git tracks both from then on.
    let added = false;
    const result = await syncWorktreeSkills(workspaceDir, worktreeRepo, {
      rename: async (from, to) => {
        if (!added) {
          added = true;
          await git(worktreeRepo, 'add', '-f', '.agents/skills/changed', '.agents/skills/removed');
        }
        await fs.rename(from, to);
      },
    });

    expect(result.updated).toEqual([]);
    expect(result.removed).toEqual([]);
    expect(await Promise.all(copies.map((copy) => fs.readFile(copy, 'utf8')))).toEqual(before);
  });

  it('running twice changes nothing on disk', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'stable-skill');
    await addSkillDir(workspaceDir, '.claude/skills', 'stable-skill');

    const first = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(first.copied.sort()).toEqual([
      '.agents/skills/stable-skill',
      '.claude/skills/stable-skill',
    ]);

    const skillMd = path.join(worktreeRepo, '.agents', 'skills', 'stable-skill', 'SKILL.md');
    const gitignore = path.join(worktreeRepo, '.agents', 'skills', 'stable-skill', '.gitignore');
    const marker = path.join(worktreeRepo, '.agents', 'skills', 'stable-skill', WORKTREE_SKILL_COPY_MARKER);
    const statSkillBefore = await fs.stat(skillMd);
    const statIgnoreBefore = await fs.stat(gitignore);
    const statMarkerBefore = await fs.stat(marker);

    await new Promise((resolve) => setTimeout(resolve, 25));

    const second = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(second.copied).toEqual([]);
    expect(second.updated).toEqual([]);
    expect(second.removed).toEqual([]);
    expect(second.warnings).toEqual([]);
    expect(second.unchanged.sort()).toEqual([
      '.agents/skills/stable-skill',
      '.claude/skills/stable-skill',
    ]);

    expect((await fs.stat(skillMd)).mtimeMs).toBe(statSkillBefore.mtimeMs);
    expect((await fs.stat(skillMd)).ino).toBe(statSkillBefore.ino);
    expect((await fs.stat(gitignore)).mtimeMs).toBe(statIgnoreBefore.mtimeMs);
    expect((await fs.stat(marker)).mtimeMs).toBe(statMarkerBefore.mtimeMs);
  });

  it('runs once on addRepoToWorkspace and stays current across createWorkspace and refreshWorkspace', async () => {
    vi.stubEnv('CONTEXTSPACE_HOME', path.join(root, 'cs-home-lifecycle'));
    await saveSkill({ name: 'skill-one', description: 'First catalog skill.', content: '# Skill One v1' });
    await saveSkill({ name: 'skill-two', description: 'Second catalog skill.', content: '# Skill Two' });

    const repoA = path.join(root, 'repo-a');
    const repoB = path.join(root, 'repo-b');
    await initGitRepo(repoA, {
      '.agents/skills/own-a/SKILL.md': '---\nname: own-a\ndescription: Own skill in A\n---\n# Own A\n',
    });
    await initGitRepo(repoB);

    const workspacesDir = path.join(root, 'workspaces');
    const wsPath = path.join(workspacesDir, 'feat-lifecycle');
    const feature: Feature = {
      id: 'feat-lifecycle',
      mode: 'worktree',
      branchName: 'feat/lifecycle',
      description: 'Lifecycle test',
      repos: [path.join(wsPath, 'repo-a')],
      originalRepos: [repoA],
      assistants: ['claude', 'codex'],
      workspacePath: wsPath,
      createdAt: new Date().toISOString(),
    };
    const selection: RepoSelection[] = [{ name: 'repo-a', path: repoA, defaultBranch: 'main' }];

    await createWorkspace(feature, selection, undefined, { workspacesDir });
    await saveWorkspaceSkillsConfig(wsPath, {
      enabledSkills: ['skill-one', 'skill-two'],
      enabledAgents: [],
      enabledCategories: [],
    });
    await generateContextFiles(
      { feature, repos: [{ name: 'repo-a', path: path.join(wsPath, 'repo-a'), defaultBranch: 'main' }] },
      feature.assistants,
      wsPath,
    );

    const wtA = path.join(wsPath, 'repo-a');
    await assertManagedCopy(path.join(wtA, '.agents', 'skills', 'skill-one'), path.join(wsPath, '.agents', 'skills', 'skill-one'));
    await assertManagedCopy(path.join(wtA, '.claude', 'skills', 'skill-one'), path.join(wsPath, '.claude', 'skills', 'skill-one'));
    expect((await git(wtA, 'status', '--porcelain')).trim()).toBe('');

    // Edit one copy in wtA so each sync emits exactly one warning; addRepoToWorkspace must sync once, not twice
    await fs.writeFile(path.join(wtA, '.agents', 'skills', 'skill-two', 'SKILL.md'), '# Edited in wtA\n', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await addRepoToWorkspace(wsPath, repoB, { exactRoot: true });
    const skillTwoWarnings = warnSpy.mock.calls.filter((args) => args.join(' ').includes('skill-two'));
    expect(skillTwoWarnings).toHaveLength(1);
    warnSpy.mockRestore();

    const wtB = path.join(wsPath, 'repo-b');
    await assertManagedCopy(path.join(wtB, '.agents', 'skills', 'skill-one'), path.join(wsPath, '.agents', 'skills', 'skill-one'));
    await assertManagedCopy(path.join(wtB, '.claude', 'skills', 'skill-two'), path.join(wsPath, '.claude', 'skills', 'skill-two'));
    expect((await git(wtB, 'status', '--porcelain')).trim()).toBe('');

    // Update skill-one, disable skill-two, and refresh
    await saveSkill({ name: 'skill-one', description: 'First catalog skill.', content: '# Skill One v2' });
    await saveWorkspaceSkillsConfig(wsPath, {
      enabledSkills: ['skill-one'],
      enabledAgents: [],
      enabledCategories: [],
    });
    await refreshWorkspace(wsPath, { force: true });

    // wtA's edited skill-two stays untouched, while wtB's clean skill-two is removed
    expect(await fs.readFile(path.join(wtA, '.agents', 'skills', 'skill-two', 'SKILL.md'), 'utf8')).toBe('# Edited in wtA\n');
    await expect(fs.lstat(path.join(wtB, '.agents', 'skills', 'skill-two'))).rejects.toThrow();
    expect(await fs.readFile(path.join(wtA, '.agents', 'skills', 'skill-one', 'SKILL.md'), 'utf8')).toContain('# Skill One v2');
    expect(await fs.readFile(path.join(wtB, '.agents', 'skills', 'skill-one', 'SKILL.md'), 'utf8')).toContain('# Skill One v2');
    expect((await git(wtB, 'status', '--porcelain')).trim()).toBe('');
  });

  it('skips symlinked or non-directory skill ancestors and ignores symlinks escaping a source skill', async () => {
    const outsideSecret = path.join(root, 'outside-secret.txt');
    await fs.writeFile(outsideSecret, 'TOP SECRET\n', 'utf8');

    const skillDir = await addSkillDir(workspaceDir, '.agents/skills', 'safe-skill');
    await fs.symlink(outsideSecret, path.join(skillDir, 'escape.txt'));
    await addSkillDir(workspaceDir, '.claude/skills', 'claude-skill');

    // Make .claude/skills a repo-owned symlink pointing outside
    const externalDir = path.join(root, 'external-dir');
    await fs.mkdir(externalDir, { recursive: true });
    await fs.mkdir(path.join(worktreeRepo, '.claude'), { recursive: true });
    await fs.symlink(externalDir, path.join(worktreeRepo, '.claude', 'skills'), process.platform === 'win32' ? 'junction' : 'dir');

    const res = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(res.copied).toEqual(['.agents/skills/safe-skill']);
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', 'skills', 'safe-skill', 'escape.txt'))).rejects.toThrow();
    await expect(fs.lstat(path.join(externalDir, 'claude-skill'))).rejects.toThrow();
  });

  it('serializes concurrent syncs on the same worktree without ENOENT or losing copies', async () => {
    for (let i = 0; i < 6; i++) {
      await addSkillDir(workspaceDir, '.agents/skills', `concurrent-${i}`, `# v1 ${i}\n`);
    }
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    for (let i = 0; i < 6; i++) {
      await addSkillDir(workspaceDir, '.agents/skills', `concurrent-${i}`, `# v2 ${i}\n`);
    }

    const results = await Promise.all([
      syncWorktreeSkills(workspaceDir, worktreeRepo),
      syncWorktreeSkills(workspaceDir, worktreeRepo),
      syncWorktreeSkills(workspaceDir, worktreeRepo),
    ]);

    expect(results.flatMap((r) => r.warnings)).toEqual([]);
    for (let i = 0; i < 6; i++) {
      const copyDir = path.join(worktreeRepo, '.agents', 'skills', `concurrent-${i}`);
      await assertManagedCopy(copyDir, path.join(workspaceDir, '.agents', 'skills', `concurrent-${i}`));
      expect(await fs.readFile(path.join(copyDir, 'SKILL.md'), 'utf8')).toContain(`# v2 ${i}`);
    }
    const wtGitDir = path.resolve(worktreeRepo, (await git(worktreeRepo, 'rev-parse', '--git-dir')).trim());
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', '.contextspace-staging'))).rejects.toThrow();
    await expect(fs.lstat(path.join(wtGitDir, 'contextspace-skill-sync.lock'))).rejects.toThrow();
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
  });

  it('never overwrites a Git-tracked skill deleted from the working tree and ignores ambient GIT_DIR/GIT_INDEX_FILE', async () => {
    // 1. Tracked skill `ccc` deleted from working tree (still in Git index)
    await addSkillDir(workspaceDir, '.agents/skills', 'ccc', '# Workspace CCC\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'keep-tracked', '# Tracked copy\n');
    await fs.rm(path.join(worktreeRepo, '.agents', 'skills', 'ccc'), { recursive: true, force: true });

    const res = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(res.copied).toEqual(['.agents/skills/keep-tracked']);
    expect(res.skipped).toContain('.agents/skills/ccc');
    expect(res.warnings.some((w) => w.includes('.agents/skills/ccc'))).toBe(true);
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', 'skills', 'ccc'))).rejects.toThrow();

    // 2. Force-track keep-tracked, then run sync with poisoned GIT_DIR + GIT_INDEX_FILE in env
    await git(worktreeRepo, 'add', '-f', '.agents/skills/keep-tracked/SKILL.md');
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'keep-tracked'), { recursive: true, force: true });
    await addSkillDir(workspaceDir, '.agents/skills', 'after-env-skill', '# After env\n');

    const unrelatedRepo = path.join(root, 'unrelated-repo');
    await initGitRepo(unrelatedRepo);
    vi.stubEnv('GIT_DIR', path.join(unrelatedRepo, '.git'));
    vi.stubEnv('GIT_INDEX_FILE', path.join(unrelatedRepo, '.git', 'index'));

    const envRes = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(envRes.copied).toEqual(['.agents/skills/after-env-skill']);
    expect(envRes.removed).toEqual([]);
    expect(envRes.warnings.some((w) => w.includes('.agents/skills/keep-tracked'))).toBe(true);
    expect(await fs.readFile(path.join(worktreeRepo, '.agents', 'skills', 'keep-tracked', 'SKILL.md'), 'utf8')).toContain('# Tracked copy');
  });

  it('restores and skips a skill if an edit is saved during the swap before deletion', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'swap-edit-skill', '# v1\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'other-skill', '# v1\n');
    await syncWorktreeSkills(workspaceDir, worktreeRepo);

    const copyDir = path.join(worktreeRepo, '.agents', 'skills', 'swap-edit-skill');
    const copySkillMd = path.join(copyDir, 'SKILL.md');

    await addSkillDir(workspaceDir, '.agents/skills', 'swap-edit-skill', '# v2\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'other-skill', '# v2\n');

    const realRename = fs.rename;
    const editDuringMove: typeof fs.rename = async (oldPath, newPath) => {
      if (String(oldPath) === copyDir && path.basename(String(newPath)).startsWith('old-')) {
        await fs.writeFile(copySkillMd, '# User edit saved during swap\n', 'utf8');
      }
      return realRename(oldPath, newPath);
    };

    const updateRes = await syncWorktreeSkills(workspaceDir, worktreeRepo, { rename: editDuringMove });
    expect(updateRes.skipped).toContain('.agents/skills/swap-edit-skill');
    expect(updateRes.updated).toEqual(['.agents/skills/other-skill']);
    expect(updateRes.warnings.some((w) => w.includes('swap-edit-skill') && w.includes('changed'))).toBe(true);
    expect(await fs.readFile(copySkillMd, 'utf8')).toBe('# User edit saved during swap\n');
    expect(await fs.readFile(path.join(worktreeRepo, '.agents', 'skills', 'other-skill', 'SKILL.md'), 'utf8')).toContain('# v2');
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', '.contextspace-staging'))).rejects.toThrow();

    // Also verify removal does not delete an edit saved right before move-aside
    const remDir = path.join(worktreeRepo, '.agents', 'skills', 'other-skill');
    const remSkillMd = path.join(remDir, 'SKILL.md');
    await fs.rm(path.join(workspaceDir, '.agents', 'skills', 'other-skill'), { recursive: true, force: true });
    const editDuringRemove: typeof fs.rename = async (oldPath, newPath) => {
      if (String(oldPath) === remDir && path.basename(String(newPath)).startsWith('old-')) {
        await fs.writeFile(remSkillMd, '# Edit saved during remove\n', 'utf8');
      }
      return realRename(oldPath, newPath);
    };

    const removeRes = await syncWorktreeSkills(workspaceDir, worktreeRepo, { rename: editDuringRemove });
    expect(removeRes.removed).toEqual([]);
    expect(removeRes.warnings.some((w) => w.includes('other-skill') && w.includes('changed'))).toBe(true);
    expect(await fs.readFile(remSkillMd, 'utf8')).toBe('# Edit saved during remove\n');
  });

  it('skips skills when Git tracks a parent folder, symlinked ancestor, or case variant in the index', async () => {
    vi.stubEnv('GIT_LITERAL_PATHSPECS', '1');

    // Case 1: tracked `ccc` deleted from disk, workspace has case-variant `CCC`
    await addSkillDir(workspaceDir, '.agents/skills', 'CCC', '# Uppercase CCC\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'sibling-ok', '# Sibling OK\n');
    await fs.rm(path.join(worktreeRepo, '.agents', 'skills', 'ccc'), { recursive: true, force: true });

    const caseRes = await syncWorktreeSkills(workspaceDir, worktreeRepo);
    expect(caseRes.skipped).toContain('.agents/skills/CCC');
    expect(caseRes.copied).toEqual(['.agents/skills/sibling-ok']);
    expect(caseRes.warnings.some((w) => w.includes('.agents/skills/CCC'))).toBe(true);
    await expect(fs.lstat(path.join(worktreeRepo, '.agents', 'skills', 'CCC'))).rejects.toThrow();

    const worktreeWithMissingLink = async (name: string, originalPath: string, linkPath: string) => {
      const worktree = path.join(root, name);
      await git(sourceRepo, 'worktree', 'add', '-b', `feat/${name}`, worktree);
      await git(worktree, 'rm', '-r', '--', originalPath);
      await fs.mkdir(path.dirname(path.join(worktree, linkPath)), { recursive: true });
      // The fixture is a Git symlink missing from disk. Seed mode 120000 directly
      // so Git for Windows never has to interpret an NTFS junction or symlink.
      const { stdout: oid } = await execa('git', ['hash-object', '-w', '--stdin'], {
        cwd: worktree,
        input: 'shared-agents-target',
      });
      await git(worktree, 'update-index', '--add', '--cacheinfo', `120000,${oid},${linkPath}`);
      expect(await git(worktree, 'ls-files', '--stage', '--', linkPath)).toBe(`120000 ${oid} 0\t${linkPath}`);
      return worktree;
    };

    // Case 2: `.agents` tracked as a symlink in Git, missing from checkout
    const wtSymlinkAgents = await worktreeWithMissingLink('wt-symlink-agents', '.agents', '.agents');
    await addSkillDir(workspaceDir, '.claude/skills', 'claude-ok', '# Claude OK\n');
    const parentRes = await syncWorktreeSkills(workspaceDir, wtSymlinkAgents);
    expect(parentRes.skipped).toContain('.agents/skills/CCC');
    expect(parentRes.skipped).toContain('.agents/skills/sibling-ok');
    expect(parentRes.copied).toEqual(['.claude/skills/claude-ok']);
    await expect(fs.lstat(path.join(wtSymlinkAgents, '.agents'))).rejects.toThrow();

    // Case 3: `.agents/skills` tracked as a symlink in Git, missing from checkout
    const wtSymlinkSkills = await worktreeWithMissingLink('wt-symlink-skills', '.agents/skills', '.agents/skills');

    const subParentRes = await syncWorktreeSkills(workspaceDir, wtSymlinkSkills);
    expect(subParentRes.skipped).toContain('.agents/skills/sibling-ok');
    expect(subParentRes.copied).toEqual(['.claude/skills/claude-ok']);
    await expect(fs.lstat(path.join(wtSymlinkSkills, '.agents', 'skills'))).rejects.toThrow();

    // Case 4: case-variant `.Agents` tracked as a symlink, missing from checkout
    const wtUpperParent = await worktreeWithMissingLink('wt-upper-parent', '.agents', '.Agents');

    const upperParentRes = await syncWorktreeSkills(workspaceDir, wtUpperParent);
    expect(upperParentRes.skipped).toContain('.agents/skills/sibling-ok');
    expect(upperParentRes.copied).toEqual(['.claude/skills/claude-ok']);
    await expect(fs.lstat(path.join(wtUpperParent, '.agents'))).rejects.toThrow();
  });

  it('stages next to skills without touching gitdir and continues syncing other skills when one publish fails', async () => {
    await addSkillDir(workspaceDir, '.agents/skills', 'aaa-good', '# AAA\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'bbb-fail', '# BBB\n');
    await addSkillDir(workspaceDir, '.agents/skills', 'ccc-good', '# CCC\n');
    await addSkillDir(workspaceDir, '.claude/skills', 'ddd-claude', '# DDD\n');

    const wtGitDir = path.resolve(worktreeRepo, (await git(worktreeRepo, 'rev-parse', '--git-dir')).trim());
    const failTarget = path.join(worktreeRepo, '.agents', 'skills', 'bbb-fail');
    const stagingDir = path.join(worktreeRepo, '.agents', '.contextspace-staging');
    const realRename = fs.rename;
    let sawStagingGitignore = false;
    let statusDuringStaging = 'not-checked';

    const guardedRename: typeof fs.rename = async (oldPath, newPath) => {
      const oldStr = String(oldPath);
      const newStr = String(newPath);
      if (oldStr.startsWith(wtGitDir) || newStr.startsWith(wtGitDir)) {
        throw Object.assign(new Error('Simulated cross-device link'), { code: 'EXDEV' });
      }
      if (oldStr.startsWith(stagingDir)) {
        const ignoreContent = await fs.readFile(path.join(stagingDir, '.gitignore'), 'utf8');
        sawStagingGitignore = ignoreContent === '*\n';
        statusDuringStaging = (await git(worktreeRepo, 'status', '--porcelain')).trim();
      }
      if (newStr === failTarget && path.basename(oldStr).startsWith('new-')) {
        throw Object.assign(new Error('Simulated publish failure'), { code: 'EIO' });
      }
      return realRename(oldPath, newPath);
    };

    const res = await syncWorktreeSkills(workspaceDir, worktreeRepo, { rename: guardedRename });
    expect(sawStagingGitignore).toBe(true);
    expect(statusDuringStaging).toBe('');
    expect(res.copied.sort()).toEqual([
      '.agents/skills/aaa-good',
      '.agents/skills/ccc-good',
      '.claude/skills/ddd-claude',
    ]);
    expect(res.skipped).toEqual(['.agents/skills/bbb-fail']);
    expect(res.warnings.some((w) => w.includes('bbb-fail') && w.includes('Simulated publish failure'))).toBe(true);

    await assertManagedCopy(path.join(worktreeRepo, '.agents', 'skills', 'aaa-good'), path.join(workspaceDir, '.agents', 'skills', 'aaa-good'));
    await assertManagedCopy(path.join(worktreeRepo, '.agents', 'skills', 'ccc-good'), path.join(workspaceDir, '.agents', 'skills', 'ccc-good'));
    await assertManagedCopy(path.join(worktreeRepo, '.claude', 'skills', 'ddd-claude'), path.join(workspaceDir, '.claude', 'skills', 'ddd-claude'));
    await expect(fs.lstat(failTarget)).rejects.toThrow();
    await expect(fs.lstat(stagingDir)).rejects.toThrow();
    await expect(fs.lstat(path.join(worktreeRepo, '.claude', '.contextspace-staging'))).rejects.toThrow();
    expect((await git(worktreeRepo, 'status', '--porcelain')).trim()).toBe('');
  });
});
