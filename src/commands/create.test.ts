import { beforeEach, describe, expect, it, vi } from 'vitest';

// The CLI create flow is interactive; every question and every other step is stubbed, so this only checks that the
// note about a workspace that stays on files is printed.
const created = vi.hoisted(() => ({ note: '', freshness: [] as unknown[], spinner: [] as string[], savedSkills: [] as unknown[] }));
vi.mock('ora', () => ({
  default: () => {
    const record = (kind: string) => (text?: string) => { created.spinner.push(`${kind}: ${text ?? ''}`); return spinner; };
    const spinner = { start: () => spinner, stop: () => spinner, succeed: record('succeed'), info: record('info'), warn: record('warn'), fail: record('fail') };
    return spinner;
  },
}));
vi.mock('@inquirer/prompts', () => ({ confirm: async () => false, input: async () => 'note ws', select: async () => '' }));
vi.mock('../core/config.js', () => ({ loadConfig: async () => ({ devDir: '/dev', workspacesDir: '/ws', scanDepth: 1, defaultAssistant: 'claude' }) }));
vi.mock('../core/projects.js', () => ({ loadProjects: async () => [], slugifyProjectName: (s: string) => s.replace(/\s+/g, '-') }));
vi.mock('../core/scanner.js', () => ({ scanForRepos: async () => [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }] }));
vi.mock('../core/workspace.js', () => ({
  resolveRepoInfos: async () => [],
  createWorkspace: async (_f: unknown, _r: unknown, _p: unknown, options?: { onNote?: (n: string) => void }) => { options?.onNote?.(created.note); return '/ws/note-ws'; },
}));
vi.mock('../utils/prompts.js', () => ({
  promptSelectRepos: async () => [{ name: 'api', path: '/dev/api', defaultBranch: 'main' }],
  promptSelectEditor: async () => null,
  promptBranchName: async () => 'b', promptDescription: async () => 'd', promptSelectAI: async () => [], promptSelectStrategy: async () => 'x',
  promptNewStrategy: async () => ({}), promptNewProjectName: async () => 'p', promptRepoBranches: async () => new Map(), promptSelectSkills: async () => [],
}));
vi.mock('../generators/index.js', () => ({ generateContextFiles: async () => undefined }));
vi.mock('../analyzers/index.js', () => ({ analyzeAllRepos: async () => new Map() }));
vi.mock('../utils/detect-ai.js', () => ({ detectAIAssistants: async () => [] }));
vi.mock('../utils/detect-editors.js', () => ({ detectEditors: async () => [] }));
vi.mock('../utils/repo-freshness.js', () => ({ checkReposFreshness: async () => created.freshness, fastForwardRepos: async () => [] }));
vi.mock('../utils/workflows.js', () => ({ getWorkflowTemplates: async () => [], saveWorkflowTemplate: async () => ({}) }));
vi.mock('./backup-offer.js', () => ({ offerBackupRemote: async () => undefined }));
vi.mock('../utils/skills-catalog.js', () => ({
  getAllSkills: async () => [],
  saveWorkspaceSkillsConfig: async (_ws: string, config: unknown) => { created.savedSkills.push(config); return config; },
}));
import { createCommand } from './create.js';

describe('ctxspace create', () => {
  beforeEach(() => { vi.restoreAllMocks(); created.freshness = []; created.spinner = []; created.savedSkills = []; });

  it('prints the note when the new workspace stays on files', async () => {
    created.note = 'This new workspace stays on files: NOTE-FROM-MOVE. Run `ctxspace plan migrate` to move it later.';
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    await createCommand({ quick: true });
    expect(lines.join('\n')).toContain('NOTE-FROM-MOVE');
  });

  it('prints nothing extra when the workspace started on the database', async () => {
    created.note = '';
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...a: unknown[]) => { lines.push(a.join(' ')); });
    await createCommand({ quick: true });
    expect(lines.join('\n')).not.toContain('stays on files');
  });

  // The Agent Skills prompt names what is always included; leaving it empty must not fall back to the default
  // config, which adds skills from the analysis (verifier-workspace and others) that the prompt never named.
  it('saves an empty Agent Skills choice, so only the always-included skills are deployed', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createCommand({});
    expect(created.savedSkills).toEqual([{ enabledSkills: [], enabledAgents: [], enabledCategories: [] }]);
  });

  it('keeps the default skills config when the prompt was never shown (quick)', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await createCommand({ quick: true });
    expect(created.savedSkills).toEqual([]);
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
      await createCommand({ quick: true });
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
