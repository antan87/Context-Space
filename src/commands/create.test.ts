import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as path from 'node:path';
import type { Feature, Project, RepoInfo, RepoSelection } from '../types.js';
import type { TtyStreams } from '../utils/interactive-tty.js';

const DEV_DIR = path.resolve('/dev');
const WS_DIR = path.resolve('/ws');
const devPath = (...parts: string[]) => path.join(DEV_DIR, ...parts);

const created = vi.hoisted(() => ({
  note: '',
  freshness: [] as unknown[],
  spinner: [] as string[],
  savedSkills: [] as unknown[],
  projects: [] as Project[],
  scannedRepos: [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }] as RepoInfo[],
  selectedReposPrompt: [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }] as RepoInfo[],
  resolvedRepos: [] as RepoSelection[],
  detectedAI: [{ name: 'claude', displayName: 'Claude Code', detected: true, command: 'claude' }] as Array<{ name: string; displayName: string; detected: boolean; command?: string }>,
  templates: [
    { id: 'solo-developer', name: 'Solo Developer', description: 'Solo', content: '# Solo', custom: false },
    { id: 'epic-multi-slice', name: 'Epic Multi-Slice', description: 'Epic', content: '# Epic', custom: false },
  ],
  skills: [
    { id: 'contextspace-explain', name: 'contextspace-explain', title: 'Explain', category: 'workflows', description: 'Explain', content: '# Explain', custom: false, alwaysOn: true },
    { id: 'review-pr', name: 'review-pr', title: 'Review PR', category: 'workflows', description: 'Review', content: '# Review', custom: true },
  ],
  createdFeatures: [] as Feature[],
  createdRepos: [] as RepoSelection[][],
  promptsCalled: [] as string[],
  detectAiCalls: 0,
  saveSkillsError: null as Error | null,
  createWorkspaceError: null as Error | null,
  resolveSpecImpl: null as null | ((spec: string) => { path: string }),
}));

vi.mock('ora', () => ({
  default: () => {
    const record = (kind: string) => (text?: string) => { created.spinner.push(`${kind}: ${text ?? ''}`); return spinner; };
    const spinner = { start: () => spinner, stop: () => spinner, succeed: record('succeed'), info: record('info'), warn: record('warn'), fail: record('fail') };
    return spinner;
  },
}));
vi.mock('@inquirer/prompts', () => ({
  confirm: async () => { created.promptsCalled.push('confirm'); return false; },
  input: async () => { created.promptsCalled.push('input'); return 'note ws'; },
  select: async () => { created.promptsCalled.push('select'); return ''; },
}));
vi.mock('../core/workspace/config.js', () => ({ loadConfig: async () => ({ devDir: path.resolve('/dev'), workspacesDir: path.resolve('/ws'), scanDepth: 1, defaultAssistant: 'claude' }) }));
vi.mock('../core/workspace/projects.js', () => ({
  loadProjects: async () => created.projects,
  slugifyProjectName: (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''),
}));
vi.mock('../core/workspace/scanner.js', () => ({ scanForRepos: async () => created.scannedRepos }));
vi.mock('../core/workspace/repo-resolver.js', () => ({
  resolveRepoSpec: async (spec: string) => {
    if (created.resolveSpecImpl) return created.resolveSpecImpl(spec);
    return { path: path.join(path.resolve('/dev'), spec) };
  },
  resolveAndDedupeRepoSpecs: async (specs: string[]) => {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const spec of specs) {
      const resolved = created.resolveSpecImpl
        ? created.resolveSpecImpl(spec)
        : { path: path.join(path.resolve('/dev'), spec) };
      const normalized = path.resolve(resolved.path);
      if (!seen.has(normalized)) {
        seen.add(normalized);
        out.push(normalized);
      }
    }
    return { paths: out };
  },
  validateAndDedupeRepoPaths: async (paths: string[]) => paths.map((p) => path.resolve(p)),
}));
vi.mock('../core/workspace/workspace.js', () => ({
  resolveRepoInfos: async (paths: string[]) =>
    created.resolvedRepos.length > 0
      ? created.resolvedRepos
      : paths.map((p) => ({ name: path.basename(p) || 'repo', path: p, defaultBranch: 'main' })),
}));
vi.mock('../workspaces/create.js', () => {
  class WorkspaceTargetConflictError extends Error {
    constructor(message: string) {
      super(message);
      this.name = 'WorkspaceTargetConflictError';
    }
  }
  return {
    WorkspaceTargetConflictError,
    assertSafeWorkspaceTarget: async (_root: string, target: string) => path.resolve(target),
    createWorkspace: async (f: Feature, r: RepoSelection[], _p: unknown, options?: { onNote?: (n: string) => void }) => {
      if (created.createWorkspaceError) throw created.createWorkspaceError;
      created.createdFeatures.push(f);
      created.createdRepos.push(r);
      options?.onNote?.(created.note);
      return f.workspacePath;
    },
  };
});
vi.mock('./prompts.js', () => ({
  promptSelectRepos: async () => { created.promptsCalled.push('promptSelectRepos'); return created.selectedReposPrompt; },
  promptSelectEditor: async () => { created.promptsCalled.push('promptSelectEditor'); return null; },
  promptBranchName: async () => { created.promptsCalled.push('promptBranchName'); return 'b'; },
  promptDescription: async () => { created.promptsCalled.push('promptDescription'); return 'd'; },
  promptSelectAI: async () => { created.promptsCalled.push('promptSelectAI'); return []; },
  promptSelectStrategy: async () => { created.promptsCalled.push('promptSelectStrategy'); return 'none'; },
  promptNewStrategy: async () => { created.promptsCalled.push('promptNewStrategy'); return { name: 'n', content: 'c' }; },
  promptNewProjectName: async () => { created.promptsCalled.push('promptNewProjectName'); return 'p'; },
  promptRepoBranches: async () => { created.promptsCalled.push('promptRepoBranches'); return new Map(); },
  promptSelectSkills: async () => { created.promptsCalled.push('promptSelectSkills'); return []; },
}));
vi.mock('../generators/index.js', () => ({ generateContextFiles: async () => undefined }));
vi.mock('../analyzers/index.js', () => ({ analyzeAllRepos: async () => new Map() }));
vi.mock('../harnesses/detect-ai.js', () => ({
  detectAIAssistants: async () => {
    created.detectAiCalls += 1;
    return created.detectedAI;
  },
}));
vi.mock('../utils/detect-editors.js', () => ({ detectEditors: async () => [] }));
vi.mock('../utils/repo-freshness.js', () => ({ checkReposFreshness: async () => created.freshness, fastForwardRepos: async () => [] }));
vi.mock('../utils/workflows.js', () => ({ getWorkflowTemplates: async () => created.templates, saveWorkflowTemplate: async () => ({}) }));
vi.mock('./backup-offer.js', () => ({ offerBackupRemote: async () => undefined }));
vi.mock('../resources/skills-catalog.js', () => ({
  getAllSkills: async () => created.skills,
  saveWorkspaceSkillsConfig: async (_ws: string, config: unknown) => {
    if (created.saveSkillsError) throw created.saveSkillsError;
    created.savedSkills.push(config);
    return config;
  },
}));

import { createCommand, parseListOption } from './create.js';

const goodTty: TtyStreams = { stdin: { isTTY: true }, stdout: { isTTY: true, columns: 100, rows: 30 } };
const noTty: TtyStreams = { stdin: { isTTY: false }, stdout: { isTTY: false } };
const zeroSizeTty: TtyStreams = { stdin: { isTTY: true }, stdout: { isTTY: true, columns: 0, rows: 0 } };

describe('ctxspace create', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    created.note = '';
    created.freshness = [];
    created.spinner = [];
    created.savedSkills = [];
    created.projects = [];
    created.scannedRepos = [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }];
    created.selectedReposPrompt = [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }];
    created.resolvedRepos = [];
    created.detectedAI = [{ name: 'claude', displayName: 'Claude Code', detected: true, command: 'claude' }];
    created.createdFeatures = [];
    created.createdRepos = [];
    created.promptsCalled = [];
    created.detectAiCalls = 0;
    created.saveSkillsError = null;
    created.createWorkspaceError = null;
    created.resolveSpecImpl = null;
    process.exitCode = undefined;
    created.scannedRepos = [{ name: 'api', path: devPath('api'), defaultBranch: 'main' }];
    created.selectedReposPrompt = [{ name: 'api', path: devPath('api'), defaultBranch: 'main' }];
  });

  it('prints the note when the new workspace stays on files', async () => {
    created.note = 'This new workspace stays on files: NOTE-FROM-MOVE. Run `ctxspace plan migrate` to move it later.';
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    await createCommand({ quick: true, tty: goodTty });
    expect(lines.join('\n')).toContain('NOTE-FROM-MOVE');
  });

  it('prints nothing extra when the workspace started on the database', async () => {
    created.note = '';
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    await createCommand({ quick: true, tty: goodTty });
    expect(lines.join('\n')).not.toContain('stays on files');
  });

  // The Agent Skills prompt names what is always included; leaving it empty must not fall back to the default
  // config, which adds skills from the analysis (verifier-workspace and others) that the prompt never named.
  it('saves an empty Agent Skills choice, so only the always-included skills are deployed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createCommand({ tty: goodTty });
    expect(created.savedSkills).toEqual([{ enabledSkills: [], enabledAgents: [], enabledCategories: [] }]);
  });

  it('keeps the default skills config when the prompt was never shown (quick)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createCommand({ quick: true, tty: goodTty });
    expect(created.savedSkills).toEqual([]);
  });

  describe('non-interactive flags, TTY safety, and repo-less workspaces', () => {
    it('parses comma-separated and array CLI list options with deduplication', () => {
      expect(parseListOption(['api,web', 'api', ' sdk '])).toEqual(['api', 'web', 'sdk']);
      expect(parseListOption('claude, codex')).toEqual(['claude', 'codex']);
      expect(parseListOption(undefined)).toEqual([]);
    });

    it('fails fast with clear non-interactive guidance when run without a TTY', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(createCommand({ tty: noTty })).rejects.toThrow(/Interactive prompts require a terminal \(TTY\)/);
      expect(created.promptsCalled).toEqual([]);
    });

    it('fails fast without entering prompts when terminal size is 0x0', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      await expect(createCommand({ tty: zeroSizeTty })).rejects.toThrow(/0x0 terminal/);
      expect(created.promptsCalled).toEqual([]);
    });

    it('requires --branch when --yes is passed', async () => {
      await expect(createCommand({ yes: true, tty: noTty })).rejects.toThrow(/--branch <name> is required with --yes/);
    });

    it('creates a repo-less workspace non-interactively with --branch and --yes (zero prompts)', async () => {
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });

      await createCommand({
        branch: 'research-ideas',
        mode: 'in-place',
        description: 'Explore architecture before choosing repos',
        assistants: 'claude,codex',
        strategy: 'none',
        yes: true,
        tty: noTty,
      });

      expect(created.promptsCalled).toEqual([]);
      expect(created.createdFeatures).toHaveLength(1);
      expect(created.createdFeatures[0]).toMatchObject({
        id: 'research-ideas',
        mode: 'in-place',
        branchName: 'research-ideas',
        description: 'Explore architecture before choosing repos',
        repos: [],
        originalRepos: [],
        assistants: ['claude', 'codex'],
      });
      expect(created.createdRepos[0]).toEqual([]);
      expect(lines.join('\n')).toContain('add-repo');
    });

    it('creates a multi-repo worktree workspace non-interactively with all flags', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);

      await createCommand({
        branch: 'feat/currency',
        repos: ['ledger-service,ledger-sdk'],
        mode: 'worktree',
        description: 'Add EUR support',
        assistants: ['claude'],
        strategy: 'solo-developer',
        skills: ['review-pr'],
        yes: true,
        open: false,
        tty: noTty,
      });

      expect(created.promptsCalled).toEqual([]);
      expect(created.detectAiCalls).toBe(0);
      expect(created.createdFeatures[0]).toMatchObject({
        id: 'feat/currency',
        mode: 'worktree',
        branchName: 'feat/currency',
        description: 'Add EUR support',
        originalRepos: [devPath('ledger-service'), devPath('ledger-sdk')],
        assistants: ['claude'],
        teamworkInstructions: '# Solo',
      });
      expect(created.createdFeatures[0]?.workspacePath).toBe(path.join(WS_DIR, 'feat', 'currency'));
      expect(created.savedSkills).toEqual([{ enabledSkills: ['review-pr'], enabledAgents: [], enabledCategories: [] }]);
    });

    it('creates a workspace from --project and rejects passing both --project and --repos', async () => {
      created.projects = [{
        id: 'ledger',
        name: 'Ledger Platform',
        repos: [{ path: devPath('ledger-api') }, { path: devPath('ledger-sdk') }],
        createdAt: '2026-12-01T00:00:00Z',
      }];
      vi.spyOn(console, 'log').mockImplementation(() => undefined);

      await expect(
        createCommand({ project: 'ledger', repos: ['api'], branch: 'feat/x', yes: true, tty: noTty }),
      ).rejects.toThrow(/either --project or --repos, not both/i);

      await createCommand({
        project: 'Ledger Platform',
        branch: 'feat/from-project',
        yes: true,
        tty: noTty,
      });

      expect(created.promptsCalled).toEqual([]);
      expect(created.createdFeatures[0]).toMatchObject({
        projectId: 'ledger',
        originalRepos: [devPath('ledger-api'), devPath('ledger-sdk')],
      });
    });

    it('rejects fully specified flags without --yes in non-TTY BEFORE creating any workspace', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => undefined);
      const allFlags = {
        mode: 'worktree' as const,
        branch: 'feat/no-yes',
        description: 'Fully specified',
        repos: 'none',
        assistants: 'none',
        strategy: 'none',
        skills: 'none',
        tty: noTty,
      };
      await expect(createCommand(allFlags)).rejects.toThrow(/Interactive prompts require a terminal \(TTY\)/);
      await expect(createCommand({ ...allFlags, open: false })).rejects.toThrow(/Interactive prompts require a terminal \(TTY\)/);
      expect(created.createdFeatures).toHaveLength(0);
    });

    it('reports the persisted workspace instead of claiming rollback when skills save fails after create', async () => {
      created.saveSkillsError = new Error('disk full');
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });

      await createCommand({
        branch: 'feat/skills-fail',
        assistants: 'claude',
        strategy: 'none',
        skills: 'none',
        yes: true,
        tty: noTty,
      });

      expect(created.createdFeatures).toHaveLength(1);
      const output = lines.join('\n');
      expect(output).toContain('Workspace was created at');
      expect(output).toContain('saving skills configuration failed');
      expect(output).not.toContain('Rolled back');
    });

    it('omits the rollback message when creation fails on a pre-claim target conflict', async () => {
      const { WorkspaceTargetConflictError } = await import('../workspaces/create.js');
      created.createWorkspaceError = new WorkspaceTargetConflictError('Workspace directory already exists and is not empty');
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      await createCommand({ branch: 'feat/conflict', assistants: 'claude', strategy: 'none', yes: true, tty: noTty });

      expect(process.exitCode).toBe(1);
      expect(lines.join('\n')).not.toContain('Rolled back');
    });

    it('allows interactive creation with zero repos when scan finds none or user picks none', async () => {
      created.scannedRepos = [];
      created.selectedReposPrompt = [];
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });

      await createCommand({ quick: true, open: false, tty: goodTty });

      expect(created.createdFeatures).toHaveLength(1);
      expect(created.createdFeatures[0]?.repos).toEqual([]);
      expect(created.promptsCalled).not.toContain('promptSelectEditor');
      expect(lines.join('\n')).toContain('none yet');
    });

    it('validates mode, branch name, presets, assistants, strategy, and skills cleanly', async () => {
      await expect(createCommand({ quick: true, flow: 'epic', branch: 'x', yes: true, tty: noTty })).rejects.toThrow(/Cannot combine --quick with --flow epic/);
      await expect(createCommand({ mode: 'bogus' as never, branch: 'x', yes: true, tty: noTty })).rejects.toThrow(/Mode must be worktree or in-place/);
      await expect(createCommand({ mode: 'worktree', branch: 'bad branch', yes: true, tty: noTty })).rejects.toThrow(/Invalid git branch name/);
      await expect(createCommand({ mode: 'worktree', branch: 'feat/a|b', yes: true, tty: noTty })).rejects.toThrow(/Invalid workspace directory name/);
      await expect(createCommand({ mode: 'worktree', branch: 'a/b/c/d', yes: true, tty: noTty })).rejects.toThrow(/too many "\/" segments/);
      await expect(createCommand({ mode: 'in-place', branch: 'CON', yes: true, tty: noTty })).rejects.toThrow(/reserved or unsafe directory name/);
      await expect(createCommand({ branch: 'feat/a', assistants: 'not-a-tool', yes: true, tty: noTty })).rejects.toThrow(/Unknown assistant/);
      await expect(createCommand({ branch: 'feat/a', strategy: 'nope', yes: true, tty: noTty })).rejects.toThrow(/Unknown strategy/);
      await expect(createCommand({ branch: 'feat/a', strategy: 'create_new', yes: true, tty: noTty })).rejects.toThrow(/requires interactive input/);
      await expect(createCommand({ branch: 'feat/a', skills: 'nonexistent-skill', yes: true, tty: noTty })).rejects.toThrow(/Unknown skill/);
    });
  });

  describe('base branch freshness', () => {
    const repo = (repoName: string, hasRemote: boolean) => ({
      repoPath: `/dev/${repoName}`, repoName, branch: 'main', defaultBranch: 'main', trackingBranch: hasRemote ? 'origin/main' : null,
      remoteName: hasRemote ? 'origin' : null, hasRemote, isClean: true, ahead: 0, behind: 0,
      status: hasRemote ? 'up-to-date' : 'untracked', message: '',
    });

    async function run(): Promise<string> {
      const lines: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
      await createCommand({ quick: true, tty: goodTty });
      return [...created.spinner, ...lines].join('\n');
    }

    it('says there is no remote to compare with when a repo has none', async () => {
      created.freshness = [repo('api', false)];
      const out = await run();
      expect(out).not.toContain('up to date with remote tracking');
      expect(out).toContain('No remote to compare base branches with');
      expect(out).toContain('api: no remote to compare with');
    });

    it('names only the repos without a remote when some have one', async () => {
      created.freshness = [repo('api', true), repo('sdk', false)];
      const out = await run();
      expect(out).toContain('sdk: no remote to compare with');
      expect(out).not.toContain('api: no remote');
      expect(out).not.toContain('Base branches are up to date with remote tracking');
    });

    // A remote without a tracking branch for the base, or a diverged base, is not "up to date" either.
    it('says which repo has no remote and which has a remote but no tracking branch, and calls neither up to date', async () => {
      created.freshness = [repo('api', false), { ...repo('sdk', true), trackingBranch: null, status: 'untracked' }];
      const out = await run();
      expect(out).not.toMatch(/are up to date|Up to date with remote tracking:/);
      expect(out).toContain('info: No base branch is up to date with remote tracking:');
      expect(out).toContain('api: no remote to compare with');
      expect(out).toContain('sdk: remote origin has no tracking branch for main');
    });

    it('names a diverged repo in a mixed set, and calls only the up-to-date one up to date', async () => {
      created.freshness = [repo('web', true), { ...repo('api', true), status: 'diverged', ahead: 2, behind: 3 }];
      const out = await run();
      expect(out).not.toContain('Base branches are up to date with remote tracking');
      expect(out).toContain('Up to date with remote tracking: web. Not up to date:');
      expect(out).toContain('api: main has diverged from origin/main (2 ahead, 3 behind)');
      expect(out).not.toContain('web: ');
    });

    // A failed fetch leaves the cached tracking ref; matching it is not a fresh check, so the qualifier stays visible.
    const cached = (repoName: string) => ({ ...repo(repoName, true), message: 'Up to date with origin/main (offline - using cached refs)', error: 'fetch failed' });

    it('does not call a repo up to date when the fetch failed and only the cached tracking ref matches', async () => {
      created.freshness = [cached('ledger-sdk')];
      const out = await run();
      expect(out).not.toContain('Base branches are up to date with remote tracking');
      expect(out).toContain('ledger-sdk: could not reach remote origin; main matches the last fetched origin/main');
    });

    it('calls only the freshly fetched repo up to date when another one could only use cached refs', async () => {
      created.freshness = [repo('web', true), cached('ledger-sdk')];
      const out = await run();
      expect(out).not.toContain('Base branches are up to date with remote tracking');
      expect(out).toContain('Up to date with remote tracking: web. Not up to date:');
      expect(out).toContain('ledger-sdk: could not reach remote origin; main matches the last fetched origin/main');
      expect(out).not.toContain('web: ');
    });

    it('keeps the up-to-date message when every repo has an up-to-date remote', async () => {
      created.freshness = [repo('api', true)];
      const out = await run();
      expect(out).toContain('succeed: Base branches are up to date with remote tracking.');
      expect(out).not.toContain('no remote');
    });
  });
});
