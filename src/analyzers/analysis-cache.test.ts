import { describe, it, expect, vi, beforeEach } from 'vitest';
import { constants } from 'node:fs';
import * as fs from 'node:fs/promises';
import { execa } from 'execa';
import {
  loadAnalysisCache,
  saveAnalysisCache,
  analysisCacheKey,
  readRepoState,
  type RepoStateOptions,
  type AnalysisCache,
} from './analysis-cache.js';
import type { ProjectAnalysis } from '../types.js';

vi.mock('node:fs/promises');
vi.mock('execa');

const mockAnalysis: ProjectAnalysis = {
  name: 'repo-1',
  path: '/ws/repo-1',
  techStack: { languages: ['typescript'], frameworks: [], buildTools: [], projectType: 'backend' },
  dependencies: [],
  ports: [],
  readmeSummary: null,
  existingAIConfigs: [],
};

/** What a cached analysis of the repo is stored under. */
const cacheKey = async (repo: string, options?: RepoStateOptions) => analysisCacheKey(await readRepoState(repo, options).catch(() => null));

/** Git answers with this commit and these uncommitted files, each a status code and a path. */
function gitHas(...files: Array<[code: string, path: string]>): void {
  const records = files.map(([code, file]) => code === '??'
    ? `? ${file}`
    : `1 ${code.replaceAll(' ', '.')} N... 100644 100644 100644 ${'1'.repeat(40)} ${'1'.repeat(40)} ${file}`);
  const stdout = ['# branch.oid abc123', '# branch.head main', ...records].map((record) => `${record}\0`).join('');
  vi.mocked(execa).mockResolvedValue({ exitCode: 0, stdout } as never);
}

/** Parses the JSON written by the most recent writeFile call. */
function lastWritten(): AnalysisCache {
  const calls = vi.mocked(fs.writeFile).mock.calls;
  const data = calls[calls.length - 1][1] as string;
  return JSON.parse(data) as AnalysisCache;
}

describe('analysis-cache', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fs.writeFile).mockResolvedValue(undefined);
    vi.mocked(fs.readlink).mockRejectedValue(Object.assign(new Error('not a link'), { code: 'EINVAL' }));
  });

  describe('loadAnalysisCache', () => {
    it('returns an empty skeleton when the file is absent', async () => {
      vi.mocked(fs.readFile).mockRejectedValue(new Error('ENOENT'));

      const cache = await loadAnalysisCache('/ws');

      expect(cache.version).toBe(1);
      expect(cache.repos).toEqual({});
    });

    it('round-trips an existing cache file', async () => {
      const existing: AnalysisCache = {
        version: 1,
        repos: {
          'repo-1': {
            repoName: 'repo-1',
            fingerprint: 'abc123',
            analyzedAt: '2026-01-01T00:00:00.000Z',
            analysis: mockAnalysis,
          },
        },
      };
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(existing) as any);

      const cache = await loadAnalysisCache('/ws');

      expect(cache.repos['repo-1']!.fingerprint).toBe('abc123');
      expect(cache.repos['repo-1']!.analysis.name).toBe('repo-1');
    });
  });

  describe('saveAnalysisCache', () => {
    it('prunes entries for repos no longer in the workspace', async () => {
      const cache: AnalysisCache = {
        version: 1,
        repos: {
          'repo-1': { repoName: 'repo-1', fingerprint: 'a', analyzedAt: '', analysis: mockAnalysis },
          'removed-repo': { repoName: 'removed-repo', fingerprint: 'b', analyzedAt: '', analysis: mockAnalysis },
        },
      };

      await saveAnalysisCache('/ws', cache, ['repo-1']);

      const written = lastWritten();
      expect(written.repos['repo-1']).toBeDefined();
      expect(written.repos['removed-repo']).toBeUndefined();
    });
  });

  describe('the key of a cached analysis', () => {
    it('returns the version-prefixed HEAD SHA for a clean tree', async () => {
      gitHas();

      const fp = await cacheKey('/ws/repo-1');

      // The version prefix gates map regeneration on upgrade, not just on repo
      // content — otherwise a generator improvement reaches no existing
      // workspace until someone runs `refresh --force`.
      expect(fp).toMatch(/^nf\S+:abc123$/);
    });

    it('extends the SHA with a dirty-files hash when the tree is dirty', async () => {
      gitHas([' M', 'src/file1.ts']);
      vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('first') as any);

      const fp = await cacheKey('/ws/repo-1');

      if (typeof constants.O_NOFOLLOW === 'number') {
        expect(fp).toMatch(/^nf\S+:abc123\+[0-9a-f]{12}$/);
      } else {
        expect(fp).toBeNull();
      }
    });

    it('invalidates every cached fingerprint when the version changes', async () => {
      // The whole point: an upgraded install must not accept the old key.
      gitHas();

      const fp = await cacheKey('/ws/repo-1');

      expect(fp).not.toBe('abc123');
      expect(fp!.split(':')[0]).not.toBe('nf');
    });

    it('changes the fingerprint when a dirty file is edited', async () => {
      gitHas([' M', 'src/file1.ts']);

      vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('first') as any);
      const before = await cacheKey('/ws/repo-1');

      vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('second') as any);
      const after = await cacheKey('/ws/repo-1');

      if (typeof constants.O_NOFOLLOW === 'number') {
        expect(before).not.toBe(after);
        expect(before).not.toBe('abc123');
      } else {
        expect(before).toBeNull();
        expect(after).toBeNull();
      }
    });

    it('changes when content inside an untracked directory changes without directory metadata changing', async () => {
      gitHas(['??', 'newdir/source.ts']);
      vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('aaaa') as any);
      const before = await cacheKey('/ws/repo-1');

      vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('bbbb') as any);
      const after = await cacheKey('/ws/repo-1');

      if (typeof constants.O_NOFOLLOW === 'number') {
        expect(after).not.toBe(before);
      } else {
        expect(before).toBeNull();
        expect(after).toBeNull();
      }
    });

    it('hashes a symlink target without reading through the link', async () => {
      gitHas([' M', 'src/link.ts']);
      vi.mocked(fs.readlink).mockResolvedValue('../outside/secret' as any);

      const fp = await cacheKey('/ws/repo-1');

      expect(fp).toMatch(/^nf\S+:abc123\+[0-9a-f]{12}$/);
      expect(fs.readFile).not.toHaveBeenCalled();
    });

    it('still names the commit when Git cannot list the changed files, as with a broken index', async () => {
      vi.mocked(execa).mockImplementation((async (_cmd: string, args: string[]) => args[0] === 'rev-parse'
        ? { exitCode: 0, stdout: 'abc123' }
        : { exitCode: 128, stdout: '' }) as never);

      expect(await readRepoState('/ws/repo-1')).toEqual({ sha: 'abc123', dirty: false, fingerprint: null, coversContent: false });
    });

    it('returns null when git fails', async () => {
      vi.mocked(execa).mockRejectedValue(new Error('not a git repository'));

      const fp = await cacheKey('/not-a-repo');

      expect(fp).toBeNull();
    });
  });
});

describe('readRepoState where a file cannot be opened without following links', () => {
  const stat = (over: Record<string, number> = {}) => ({ size: 10, mtimeMs: 1000, ctimeMs: 1000, ino: 7, ...over }) as any;
  const windows = { hasNoFollow: false } as const;
  const fingerprint = async (options: RepoStateOptions = windows) => (await readRepoState('/ws/repo-1', options)).fingerprint;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fs.readlink).mockRejectedValue(Object.assign(new Error('not a link'), { code: 'EINVAL' }));
    vi.mocked(fs.lstat).mockResolvedValue(stat());
    gitHas([' M', 'src/file1.ts']);
  });

  it('has no key to reuse a cached analysis under, because the bytes were not read', async () => {
    expect(await cacheKey('/ws/repo-1', windows)).toBeNull();
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it('fingerprints an uncommitted file without opening it', async () => {
    const fp = await fingerprint();

    expect(fp).toMatch(/^nf\S+:abc123\+[0-9a-f]{12}$/);
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it('is the same fingerprint every time while nothing changes, so a refresh can settle on it', async () => {
    expect(await fingerprint()).toBe(await fingerprint());
  });

  it.each([
    ['its size', { size: 11 }],
    ['its modified time', { mtimeMs: 2000 }],
    ['its change time', { ctimeMs: 2000 }],
    ['its identity on disk', { ino: 8 }],
  ])('changes when %s changes', async (_what, change) => {
    const before = await fingerprint();
    vi.mocked(fs.lstat).mockResolvedValue(stat(change));

    expect(await fingerprint()).not.toBe(before);
  });

  it('changes when a different file is the uncommitted one', async () => {
    const before = await fingerprint();
    gitHas([' M', 'src/file2.ts']);

    expect(await fingerprint()).not.toBe(before);
  });

  it('records a deleted file as missing, and that differs from the file being there', async () => {
    const present = await fingerprint();
    vi.mocked(fs.lstat).mockRejectedValue(Object.assign(new Error('gone'), { code: 'ENOENT' }));

    const deleted = await fingerprint();

    expect(deleted).toMatch(/^nf\S+:abc123\+[0-9a-f]{12}$/);
    expect(deleted).not.toBe(present);
  });

  it('still reads a symlink by its target, never through the link', async () => {
    vi.mocked(fs.readlink).mockResolvedValue('../outside/secret' as any);

    const fp = await fingerprint();

    expect(fp).toMatch(/^nf\S+:abc123\+[0-9a-f]{12}$/);
    expect(fs.lstat).not.toHaveBeenCalled();
    expect(fs.readFile).not.toHaveBeenCalled();
  });

  it('needs no file information for a clean tree', async () => {
    gitHas();

    expect(await fingerprint()).toMatch(/^nf\S+:abc123$/);
    expect(await cacheKey('/ws/repo-1', windows)).toBe(await fingerprint());
    expect(fs.lstat).not.toHaveBeenCalled();
  });

  it('hashes the real bytes where files can be opened safely', async () => {
    vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('first') as any);
    const before = await fingerprint({ hasNoFollow: true });
    vi.mocked(fs.readFile).mockResolvedValue(Buffer.from('second') as any);
    const after = await fingerprint({ hasNoFollow: true });

    expect(fs.lstat).not.toHaveBeenCalled();
    expect(after).not.toBe(before);
  });
});
