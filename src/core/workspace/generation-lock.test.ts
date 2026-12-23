import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as analysisCache from '../../analyzers/analysis-cache.js';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import fse from 'fs-extra';
import { execa } from 'execa';

import {
  captureGenerationSnapshot,
  checkGenerationLock,
  hashGeneratedContent,
  readGenerationLock,
  renderFreshnessBanner,
  updateGeneratedViews,
  writeGenerationLock,
  type GenerationSnapshot,
} from './generation-lock.js';
import { getStorageProvider, setActiveStorageProvider } from '../adapters/registry.js';
import type { StoragePort } from '../ports/storage.js';
import { saveSkill, saveWorkspaceSkillsConfig } from '../../resources/skills-catalog.js';
import { gitCallsDuring } from '../../test-support/git-calls.js';

import { PRIMARY_MANIFEST_FILE, PRIMARY_LOCK_FILE, PRIMARY_CONFIG_DIR_NAME, BRAND_NAME } from '../../utils/constants.js';

describe('generation lock', () => {
  let workspacePath: string;
  let repoPath: string;

  beforeEach(async () => {
    setActiveStorageProvider(getStorageProvider('local'));
    workspacePath = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-lock-'));
    repoPath = path.join(workspacePath, 'repo');
    await fs.mkdir(repoPath);
    await execa('git', ['init'], { cwd: repoPath });
    await execa('git', ['config', 'user.name', 'ContextSpace Test'], { cwd: repoPath });
    await execa('git', ['config', 'user.email', 'contextspace-test@local'], { cwd: repoPath });
    await fs.writeFile(path.join(repoPath, 'README.md'), '# repo\n');
    await execa('git', ['add', 'README.md'], { cwd: repoPath });
    await execa('git', ['commit', '-m', 'fixture'], { cwd: repoPath });
    await fs.writeFile(path.join(workspacePath, PRIMARY_MANIFEST_FILE), JSON.stringify({
      id: 'lock-test', mode: 'in-place', branchName: 'lock-test', description: 'test',
      repos: [repoPath], assistants: [], workspacePath, createdAt: new Date().toISOString(),
    }));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    setActiveStorageProvider(getStorageProvider('local'));
    await fse.remove(workspacePath);
  });

  async function createLock(): Promise<void> {
    const repos = [{ name: 'repo', path: repoPath, defaultBranch: 'main' }];
    const snapshot = await captureGenerationSnapshot(repos);
    await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), `${renderFreshnessBanner(snapshot)}\n\n# Test\n`);
    await writeGenerationLock(workspacePath, snapshot, [{ path: 'AGENTS.md', source: 'test' }]);
  }

  it('accepts the exact repo and generated-output snapshot', async () => {
    await createLock();
    await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
  });

  it('asks Git one question per repo, to take the snapshot and to check it, also when files have changed', async () => {
    expect(await gitCallsDuring(createLock)).toEqual(['status']);
    await checkGenerationLock(workspacePath); // The first check also finds the default branch, which is then remembered.
    expect(await gitCallsDuring(() => checkGenerationLock(workspacePath))).toEqual(['status']);
    await fs.writeFile(path.join(repoPath, 'README.md'), '# changed\n');
    expect(await gitCallsDuring(() => checkGenerationLock(workspacePath))).toEqual(['status']);
  });

  it('records the state the repos were analyzed in, so a file changed while they were analyzed counts as a change', async () => {
    const repos = [{ name: 'repo', path: repoPath, defaultBranch: 'main' }];
    const analyzed = new Map([[repoPath, await analysisCache.readRepoState(repoPath)]]);
    await fs.writeFile(path.join(repoPath, 'README.md'), '# changed meanwhile\n');

    let snapshot!: GenerationSnapshot;
    expect(await gitCallsDuring(async () => { snapshot = await captureGenerationSnapshot(repos, analyzed); })).toEqual([]);
    await writeGenerationLock(workspacePath, snapshot, []);

    expect((await checkGenerationLock(workspacePath)).drift).toEqual([expect.objectContaining({ kind: 'repo', name: 'repo' })]);
  });

  it('retains generatedAt when refresh reproduces the identical snapshot and outputs', async () => {
    await createLock();
    const before = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_LOCK_FILE), 'utf-8')) as { generatedAt: string };
    const snapshot = await captureGenerationSnapshot([{ name: 'repo', path: repoPath, defaultBranch: 'main' }]);
    snapshot.generatedAt = '2099-01-01T00:00:00.000Z';
    await writeGenerationLock(workspacePath, snapshot, [{ path: 'AGENTS.md', source: 'test' }]);
    const after = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_LOCK_FILE), 'utf-8')) as { generatedAt: string };

    expect(after.generatedAt).toBe(before.generatedAt);
  });

  it('detects dirty repo state and injects a loud bounded banner', async () => {
    await createLock();
    await fs.writeFile(path.join(repoPath, 'README.md'), '# changed\n');
    const result = await checkGenerationLock(workspacePath, { markDocuments: true });
    expect(result.fresh).toBe(false);
    expect(result.drift).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'repo', name: 'repo' })]));
    expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf-8')).toContain(`STALE ${BRAND_NAME.toUpperCase()} CONTEXT`);
  });

  it('still proves clean-to-dirty drift when dirty bytes cannot be fingerprinted', async () => {
    await createLock();
    await fs.writeFile(path.join(repoPath, 'README.md'), '# changed without a safe file-open flag\n');
    const real = analysisCache.readRepoState;
    vi.spyOn(analysisCache, 'readRepoState').mockImplementation(async (...args) => ({ ...await real(...args), fingerprint: null }));
    const result = await checkGenerationLock(workspacePath, { markDocuments: true });
    expect(result.drift).toContainEqual(expect.objectContaining({ kind: 'repo', name: 'repo' }));
    expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8')).toContain('with uncommitted changes');
  });

  it('gives a repo with uncommitted files a real fingerprint on every platform, so generation never has to give up on it', async () => {
    await fs.writeFile(path.join(repoPath, 'README.md'), '# dirty\n');
    const snapshot = await captureGenerationSnapshot([
      { name: 'repo', path: repoPath, defaultBranch: 'main' },
    ]);

    // Where the platform can open a file without following links the bytes are hashed; where it cannot
    // (Windows) the file's size and timestamps are used instead. Either way there is a fingerprint, so
    // the snapshot is never recorded as unreadable and the notice never has to say it cannot be verified.
    expect(snapshot.repos.repo!.fingerprint).toContain('+');
    expect(snapshot.repos.repo!.fingerprint).not.toMatch(/^uncacheable:/);
    expect(renderFreshnessBanner(snapshot)).not.toContain('CANNOT BE VERIFIED');
  });

  it('reports an unverifiable same-revision snapshot without claiming known staleness', async () => {
    await createLock();
    const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
    const lock = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    lock.repos.repo.fingerprint = 'uncacheable:platform';
    await fs.writeFile(lockPath, JSON.stringify(lock));
    const result = await checkGenerationLock(workspacePath, { markDocuments: true });
    expect(result.fresh).toBe(false);
    expect(result.drift).toContainEqual(expect.objectContaining({ kind: 'unverified', name: 'repo' }));
    const banner = await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8');
    expect(banner).toContain('CANNOT BE VERIFIED');
    expect(banner).not.toContain('STALE');
    expect(banner).not.toContain('Run `ctxspace refresh` before');
  });

  it('says what is degraded, what is still checked and how to clear an unverifiable snapshot', async () => {
    await createLock();
    const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
    const lock = JSON.parse(await fs.readFile(lockPath, 'utf8'));
    lock.repos.repo.fingerprint = 'uncacheable:platform';
    await fs.writeFile(lockPath, JSON.stringify(lock));
    const result = await checkGenerationLock(workspacePath, { markDocuments: true });

    const banner = await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8');
    const message = result.drift.find((item) => item.kind === 'unverified')!.message;
    for (const text of [banner, message]) {
      expect(text).toContain('they could not be fingerprinted');
      expect(text).toContain('Commits are still checked');
      expect(text).toContain('run `ctxspace refresh`');
      expect(text).toContain('make sure git can read the repository');
      expect(text).not.toContain('Windows');
    }
    expect(banner).toContain('Uncommitted changes in repo cannot be checked');
    expect(banner).toContain('check live state with `ctxspace status`');
  });

  describe('on a platform that cannot open files without following links (Windows)', () => {
    // The real fingerprint, told it is on such a platform. Bytes are never read there.
    beforeEach(() => {
      const real = analysisCache.readRepoState;
      vi.spyOn(analysisCache, 'readRepoState').mockImplementation((repo) => real(repo, { hasNoFollow: false }));
    });
    const unverified = expect.objectContaining({ kind: 'unverified', name: 'repo' });
    const stale = expect.objectContaining({ kind: 'repo', name: 'repo' });

    it('settles on a refresh while files are uncommitted, instead of staying unverifiable', async () => {
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');

      await createLock();

      const lock = JSON.parse(await fs.readFile(path.join(workspacePath, PRIMARY_LOCK_FILE), 'utf8'));
      expect(lock.repos.repo.fingerprint).not.toMatch(/^uncacheable:/);
      expect(await checkGenerationLock(workspacePath)).toMatchObject({ fresh: true, drift: [] });
      expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8')).not.toContain('CANNOT BE VERIFIED');
    });

    it('still notices an edit to an uncommitted file made after the context was generated', async () => {
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');
      await createLock();

      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted, then edited further\n');

      const result = await checkGenerationLock(workspacePath);
      expect(result.fresh).toBe(false);
      expect(result.drift).toContainEqual(stale);
      expect(result.drift).not.toContainEqual(unverified);
    });

    it('is fresh again after the next refresh, and after committing and refreshing', async () => {
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');
      await createLock();
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted, then edited further\n');
      await createLock();
      expect(await checkGenerationLock(workspacePath)).toMatchObject({ fresh: true, drift: [] });

      await execa('git', ['commit', '-am', 'save the work'], { cwd: repoPath });
      expect((await checkGenerationLock(workspacePath)).drift).toContainEqual(stale);
      await createLock();
      expect(await checkGenerationLock(workspacePath)).toMatchObject({ fresh: true, drift: [] });
    });

    it('clears, with one refresh, a lock an older version recorded as unreadable on this platform', async () => {
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');
      await createLock();
      const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
      const lock = JSON.parse(await fs.readFile(lockPath, 'utf8'));
      lock.repos.repo.fingerprint = `uncacheable:${lock.repos.repo.sha}`;
      await fs.writeFile(lockPath, JSON.stringify(lock));
      expect((await checkGenerationLock(workspacePath)).drift).toContainEqual(unverified);

      await createLock();

      expect(await checkGenerationLock(workspacePath)).toMatchObject({ fresh: true, drift: [] });
    });

    it('does not weaken the analysis cache: an analysis of uncommitted files is never reused', async () => {
      await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');

      expect(analysisCache.analysisCacheKey(await analysisCache.readRepoState(repoPath))).toBeNull();
    });
  });

  it('stays unverified, with a way out that names git, when git cannot report on the repository', async () => {
    await fs.writeFile(path.join(repoPath, 'README.md'), '# uncommitted\n');
    await fs.writeFile(path.join(repoPath, '.git', 'index'), 'not an index');

    await createLock();
    const result = await checkGenerationLock(workspacePath, { markDocuments: true });

    expect(result.drift).toContainEqual(expect.objectContaining({ kind: 'unverified', name: 'repo' }));
    const message = result.drift.find((item) => item.kind === 'unverified')!.message;
    expect(message).toContain('make sure git can read the repository');
    expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf8')).toContain('CANNOT BE VERIFIED');
  });

  it('detects edits outside the mutable freshness banner', async () => {
    await createLock();
    await fs.appendFile(path.join(workspacePath, 'AGENTS.md'), 'manual edit\n');
    const result = await checkGenerationLock(workspacePath);
    expect(result.drift).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'output', name: 'AGENTS.md' })]));
  });

  describe('enabled skills', () => {
    let libraryHome: string;
    const savedEnv = {
      nexusflow: process.env.NEXUSFLOW_HOME,
      contextspace: process.env.CONTEXTSPACE_HOME,
      home: process.env.HOME,
      userProfile: process.env.USERPROFILE,
    };
    const restoreEnv = (key: string, value: string | undefined) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    };

    beforeEach(async () => {
      // The check reads the skill library, so keep it away from the real one.
      libraryHome = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-lock-library-'));
      process.env.NEXUSFLOW_HOME = libraryHome;
      delete process.env.CONTEXTSPACE_HOME;
      // Every workspace gets the explain skill; these tests are about the skills they pick, so it has its copy already
      await writeSkillCopy('.claude/skills', 'contextspace-explain');
    });

    afterEach(async () => {
      restoreEnv('NEXUSFLOW_HOME', savedEnv.nexusflow);
      restoreEnv('CONTEXTSPACE_HOME', savedEnv.contextspace);
      restoreEnv('HOME', savedEnv.home);
      restoreEnv('USERPROFILE', savedEnv.userProfile);
      await fse.remove(libraryHome);
    });

    async function writeSkillCopy(folder: string, id: string): Promise<void> {
      const dir = path.join(workspacePath, folder, id);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'SKILL.md'), `---\nname: ${id}\ndescription: test\n---\n# ${id}\n`);
    }
    const addToLibrary = (id: string, category = 'general') =>
      saveSkill({ name: id, category, description: `About ${id}`, content: `# ${id}` });

    it('reports an enabled skill that has no copy in either skill folder', async () => {
      await addToLibrary('pr-review-toolkit');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['pr-review-toolkit'] });

      const result = await checkGenerationLock(workspacePath);

      expect(result.fresh).toBe(false);
      expect(result.drift).toEqual([expect.objectContaining({ kind: 'skill', name: 'pr-review-toolkit' })]);
      const message = result.drift[0]!.message;
      expect(message).toContain('pr-review-toolkit');
      expect(message).toContain('.agents/skills/ or .claude/skills/');
      expect(message).toContain('`ctxspace refresh`');
      expect(message).not.toContain('no longer in your library');
    });

    it('does not turn the generated views into a stale-context banner for a missing skill', async () => {
      await addToLibrary('pr-review-toolkit');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['pr-review-toolkit'] });

      const result = await checkGenerationLock(workspacePath, { markDocuments: true });

      expect(result.fresh).toBe(false);
      expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf-8')).not.toContain('STALE');
    });

    it.each(['.claude/skills', '.agents/skills'])('is fresh once the skill has a copy in %s', async (folder) => {
      await addToLibrary('pr-review-toolkit');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['pr-review-toolkit'] });
      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: false });

      await writeSkillCopy(folder, 'pr-review-toolkit');

      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });

    it('names only the enabled skills that are still missing', async () => {
      await addToLibrary('present-skill');
      await addToLibrary('absent-skill');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['present-skill', 'absent-skill'] });
      await writeSkillCopy('.claude/skills', 'present-skill');

      const result = await checkGenerationLock(workspacePath);

      expect(result.drift.map((item) => [item.kind, item.name])).toEqual([['skill', 'absent-skill']]);
    });

    it('does not report a skill that is disabled', async () => {
      await addToLibrary('pr-review-toolkit');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, {
        enabledSkills: ['pr-review-toolkit'],
        disabledSkills: ['pr-review-toolkit'],
      });

      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });

    it('reports a skill that a subscribed category brings in and has no copy, but not one switched off in it', async () => {
      await addToLibrary('review-pr', 'pull-requests');
      await addToLibrary('write-description', 'pull-requests');
      await addToLibrary('standup', 'notes');
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, {
        enabledSkills: [],
        enabledCategories: ['pull-requests'],
        disabledSkills: ['write-description'],
      });

      const result = await checkGenerationLock(workspacePath);

      expect(result.drift.map((item) => [item.kind, item.name])).toEqual([['skill', 'review-pr']]);

      await writeSkillCopy('.agents/skills', 'review-pr');
      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });

    it('does not ask for a copy of a skill a harness ships', async () => {
      const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-lock-home-')));
      try {
        await fs.mkdir(path.join(home, '.claude', 'skills', 'pdf'), { recursive: true });
        await fs.writeFile(path.join(home, '.claude', 'skills', 'pdf', 'SKILL.md'), '---\nname: pdf\ndescription: From Claude\n---\n# PDF\n');
        // Harness folders are only read in a real home.
        delete process.env.NEXUSFLOW_HOME;
        process.env.HOME = home;
        process.env.USERPROFILE = home;
        await createLock();
        await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['pdf'], enabledCategories: ['general'] });

        await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
      } finally {
        await fse.remove(home);
      }
    });

    it('says so when an enabled skill is no longer in the library and nothing of it is left', async () => {
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['deleted-skill'] });

      const result = await checkGenerationLock(workspacePath);

      expect(result.drift).toEqual([expect.objectContaining({ kind: 'skill', name: 'deleted-skill' })]);
      expect(result.drift[0]!.message).toContain('Enabled skill deleted-skill is no longer in your library');
      expect(result.drift[0]!.message).toContain('turn it off for this workspace');
    });

    it('does not report an enabled skill with a copy that the library does not hold, such as one built from the analysis', async () => {
      await createLock();
      await saveWorkspaceSkillsConfig(workspacePath, { enabledSkills: ['verifier-workspace'] });
      await writeSkillCopy('.agents/skills', 'verifier-workspace');

      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });

    it('does not fail the check when the skills file cannot be read', async () => {
      await createLock();
      const configDir = path.join(workspacePath, PRIMARY_CONFIG_DIR_NAME);
      await fs.mkdir(configDir, { recursive: true });
      await fs.writeFile(path.join(configDir, 'skills.json'), '{ not json');

      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });
  });

  it('does not read an output that is no longer generated as drift, whether its file is still there, edited or gone', async () => {
    await createLock();
    const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
    // As a version that still wrote WORKSPACE.md recorded it.
    await fs.writeFile(path.join(workspacePath, 'WORKSPACE.md'), '<!-- AUTO-GENERATED from AGENTS.md — do not edit -->\n\n# Workspace: lock-test\n');
    const lock = JSON.parse(await fs.readFile(lockPath, 'utf-8')) as { outputs: Record<string, unknown> };
    lock.outputs['WORKSPACE.md'] = { hash: 'recorded-by-the-older-version', source: 'AGENTS.md', location: 'workspace' };
    await fs.writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n');

    await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    await fs.rm(path.join(workspacePath, 'WORKSPACE.md'));
    await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });

    // A real view that goes missing is still drift.
    await fs.rm(path.join(workspacePath, 'AGENTS.md'));
    const result = await checkGenerationLock(workspacePath);
    expect(result.drift.map((item) => item.name)).toEqual(['AGENTS.md']);
  });

  it('leaves a retired output alone when the views are updated or marked stale', async () => {
    await createLock();
    const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
    const old = '<!-- AUTO-GENERATED from AGENTS.md — do not edit -->\n\n# Workspace: lock-test\n';
    await fs.writeFile(path.join(workspacePath, 'WORKSPACE.md'), old);
    const lock = JSON.parse(await fs.readFile(lockPath, 'utf-8')) as { outputs: Record<string, unknown> };
    lock.outputs['WORKSPACE.md'] = { hash: hashGeneratedContent(old), source: 'AGENTS.md', location: 'workspace' };
    await fs.writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n');

    const changed = await updateGeneratedViews(workspacePath, 'AGENTS.md', (content) => `${content}\nmore\n`);

    expect(changed).toEqual(['AGENTS.md']);
    expect(await fs.readFile(path.join(workspacePath, 'WORKSPACE.md'), 'utf-8')).toBe(old);
  });

  it('marks context stale when the generator version changes', async () => {
    await createLock();
    const lockPath = path.join(workspacePath, PRIMARY_LOCK_FILE);
    const lock = JSON.parse(await fs.readFile(lockPath, 'utf-8')) as { toolVersion: string };
    lock.toolVersion = '0.0.0-old';
    await fs.writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n');

    const result = await checkGenerationLock(workspacePath, { markDocuments: true });

    expect(result.drift).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'tool' })]));
    expect(await fs.readFile(path.join(workspacePath, 'AGENTS.md'), 'utf-8')).toContain(`Generated with ${BRAND_NAME} 0.0.0-old`);
  });

  it('hashes local binary resource bytes without UTF-8 replacement collisions', async () => {
    const assetPath = path.join(workspacePath, '.agents', 'skills', 'demo', 'assets', 'sample.bin');
    await fs.mkdir(path.dirname(assetPath), { recursive: true });
    await fs.writeFile(assetPath, Buffer.from([0x80]));
    const snapshot = await captureGenerationSnapshot([{ name: 'repo', path: repoPath, defaultBranch: 'main' }]);
    await writeGenerationLock(workspacePath, snapshot, [{
      path: '.agents/skills/demo/assets/sample.bin',
      source: 'test asset',
      location: 'local',
    }]);

    await fs.writeFile(assetPath, Buffer.from([0x81]));
    const result = await checkGenerationLock(workspacePath);

    expect(result.drift).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'output', name: '.agents/skills/demo/assets/sample.bin' }),
    ]));
  });

  it('reads workspace documents through the active storage adapter', async () => {
    const documents = new Map<string, string>([['AGENTS.md', '# Adapter context\n']]);
    const adapter: StoragePort = {
      meta: { name: 'memory', displayName: 'Memory', description: 'test', configFields: [] },
      writeWorkspaceFile: async (_workspace, _feature, filename, content) => { documents.set(filename, content); },
      readWorkspaceFile: async (_workspace, _feature, filename) => {
        const content = documents.get(filename);
        if (content === undefined) throw new Error('missing');
        return content;
      },
      workspaceFileExists: async (_workspace, _feature, filename) => documents.has(filename),
      resolveWorkspaceFileUrl: (_workspace, _feature, filename) => `memory:${filename}`,
      writeBaseFile: async () => {},
      readBaseFile: async () => '',
      baseFileExists: async () => false,
      resolveBaseFileUrl: () => 'memory:base',
      deleteWorkspace: async () => {},
    };
    setActiveStorageProvider(adapter);
    const snapshot = await captureGenerationSnapshot([{ name: 'repo', path: repoPath, defaultBranch: 'main' }]);
    await writeGenerationLock(workspacePath, snapshot, [{ path: 'AGENTS.md', source: 'test', location: 'workspace' }]);
    await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true });

    documents.set('AGENTS.md', '# Changed adapter context\n');
    const result = await checkGenerationLock(workspacePath);
    expect(result.drift).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'output', name: 'AGENTS.md' })]));
  });

  describe('changing generated views in place', () => {
    async function createViews(): Promise<void> {
      const snapshot = await captureGenerationSnapshot([{ name: 'repo', path: repoPath, defaultBranch: 'main' }]);
      await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), `${renderFreshnessBanner(snapshot)}\n\n# Test\n\nold list\n`);
      await fs.writeFile(path.join(workspacePath, 'COPY.md'), 'copy of the old list\n');
      await fs.writeFile(path.join(workspacePath, 'OTHER.md'), 'old list in another view\n');
      await writeGenerationLock(workspacePath, snapshot, [
        { path: 'AGENTS.md', source: 'workspace snapshot' },
        { path: 'COPY.md', source: 'AGENTS.md' },
        { path: 'OTHER.md', source: 'something else' },
      ]);
    }
    const swap = (content: string) => content.replace('old list', 'new list');
    const read = (name: string) => fs.readFile(path.join(workspacePath, name), 'utf-8');

    it('changes the source view and the views copied from it, and records their new hashes', async () => {
      await createViews();

      const changed = await updateGeneratedViews(workspacePath, 'AGENTS.md', swap);

      expect(changed.sort()).toEqual(['AGENTS.md', 'COPY.md']);
      expect(await read('AGENTS.md')).toContain('new list');
      expect(await read('COPY.md')).toBe('copy of the new list\n');
      expect(await read('OTHER.md')).toBe('old list in another view\n');
      // The change does not read as drift.
      await expect(checkGenerationLock(workspacePath)).resolves.toMatchObject({ fresh: true, drift: [] });
    });

    it('keeps the snapshot, so a stale context stays stale', async () => {
      await createViews();
      const before = await readGenerationLock(workspacePath);
      await fs.writeFile(path.join(repoPath, 'README.md'), '# changed\n');

      await updateGeneratedViews(workspacePath, 'AGENTS.md', swap);

      const after = await readGenerationLock(workspacePath);
      expect(after).toMatchObject({ generatedAt: before!.generatedAt, toolVersion: before!.toolVersion, repos: before!.repos });
      const check = await checkGenerationLock(workspacePath);
      expect(check.drift).toEqual([expect.objectContaining({ kind: 'repo', name: 'repo' })]);
    });

    it('leaves a view someone edited by hand for a refresh to report', async () => {
      await createViews();
      await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), '# My own notes\n\nold list\n');

      const changed = await updateGeneratedViews(workspacePath, 'AGENTS.md', swap);

      expect(changed).toEqual(['COPY.md']);
      expect(await read('AGENTS.md')).toBe('# My own notes\n\nold list\n');
      const check = await checkGenerationLock(workspacePath);
      expect(check.drift).toEqual([expect.objectContaining({ kind: 'output', name: 'AGENTS.md' })]);
    });

    it('writes nothing when the change leaves a view as it was', async () => {
      await createViews();
      const lockBefore = await fs.readFile(path.join(workspacePath, PRIMARY_LOCK_FILE), 'utf-8');

      expect(await updateGeneratedViews(workspacePath, 'AGENTS.md', (content) => content)).toEqual([]);

      expect(await fs.readFile(path.join(workspacePath, PRIMARY_LOCK_FILE), 'utf-8')).toBe(lockBefore);
    });

    it('does nothing for a workspace that was never generated', async () => {
      await fs.writeFile(path.join(workspacePath, 'AGENTS.md'), 'old list\n');

      expect(await updateGeneratedViews(workspacePath, 'AGENTS.md', swap)).toEqual([]);

      expect(await read('AGENTS.md')).toBe('old list\n');
      await expect(fs.access(path.join(workspacePath, PRIMARY_LOCK_FILE))).rejects.toThrow();
    });

    it('skips a view that is missing instead of failing the others', async () => {
      await createViews();
      await fs.rm(path.join(workspacePath, 'COPY.md'));

      expect(await updateGeneratedViews(workspacePath, 'AGENTS.md', swap)).toEqual(['AGENTS.md']);
    });
  });
});
