import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';

const readdirTracker = vi.hoisted(() => ({
  track: false,
  active: 0,
  peak: 0,
  delayBySuffix: new Map<string, number>(),
}));

vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
  return {
    ...actual,
    readdir: (async (...args: Parameters<typeof actual.readdir>) => {
      const target = String(args[0]);
      let delayMs = 0;
      for (const [suffix, ms] of readdirTracker.delayBySuffix) {
        if (target.endsWith(suffix)) {
          delayMs = ms;
          break;
        }
      }
      if (!readdirTracker.track && delayMs === 0) return actual.readdir(...args);
      if (readdirTracker.track) {
        readdirTracker.active += 1;
        readdirTracker.peak = Math.max(readdirTracker.peak, readdirTracker.active);
      }
      try {
        await new Promise((resolve) => setTimeout(resolve, delayMs || 5));
        return await actual.readdir(...args);
      } finally {
        if (readdirTracker.track) readdirTracker.active -= 1;
      }
    }) as typeof actual.readdir,
  };
});

import * as fs from 'node:fs/promises';
import { LIST_WORKSPACES_CONCURRENCY, listWorkspaces } from './workspace.js';
import { PRIMARY_MANIFEST_FILE } from '../../utils/constants.js';
import { MAX_WORKSPACE_ID_SEGMENTS } from '../../utils/git.js';

async function writeManifest(dir: string, id: string, extra: Record<string, unknown> = {}) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, PRIMARY_MANIFEST_FILE), JSON.stringify({
    id,
    branchName: id,
    description: id,
    repos: [],
    workspacePath: dir,
    assistants: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    mode: 'worktree',
    ...extra,
  }), 'utf-8');
}

async function expectedDepthFirstIds(rootDir: string, maxDepth: number): Promise<string[]> {
  const result: string[] = [];
  async function walk(dir: string, depth: number): Promise<void> {
    if (depth > maxDepth) return;
    const entries = await fs.readdir(dir, { withFileTypes: true });
    if (entries.some((entry) => entry.isFile() && entry.name === PRIMARY_MANIFEST_FILE)) {
      try {
        const parsed = JSON.parse(await fs.readFile(path.join(dir, PRIMARY_MANIFEST_FILE), 'utf-8')) as { id?: string };
        if (parsed.id) {
          result.push(parsed.id);
          return;
        }
      } catch {
        // Fall through to child directories just like listWorkspaces.
      }
    }
    for (const entry of entries) {
      if (entry.isDirectory()) await walk(path.join(dir, entry.name), depth + 1);
    }
  }
  await walk(rootDir, 1);
  return result;
}

describe('listWorkspaces (real filesystem)', () => {
  let root: string;

  beforeEach(async () => {
    readdirTracker.track = false;
    readdirTracker.active = 0;
    readdirTracker.peak = 0;
    readdirTracker.delayBySuffix.clear();
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-ws-list-'));
  });

  afterEach(async () => {
    readdirTracker.track = false;
    readdirTracker.delayBySuffix.clear();
    vi.restoreAllMocks();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('discovers 40+ workspaces across top-level and nested folders in exact depth-first order', async () => {
    for (let i = 0; i < 30; i += 1) {
      const id = `top-${String(i).padStart(2, '0')}`;
      await writeManifest(path.join(root, id), id);
    }

    // Valid manifest with a nested child manifest that must be ignored.
    await writeManifest(path.join(root, 'top-00', 'nested-ignored'), 'nested-ignored');

    // Valid nested workspaces inside a grouping folder.
    for (let i = 0; i < 12; i += 1) {
      const id = `group/sub-${String(i).padStart(2, '0')}`;
      await writeManifest(path.join(root, 'group', `sub-${String(i).padStart(2, '0')}`), id);
    }

    // Corrupt manifest at parent should fall through to discover valid child.
    await fs.mkdir(path.join(root, 'corrupt-parent'), { recursive: true });
    await fs.writeFile(path.join(root, 'corrupt-parent', PRIMARY_MANIFEST_FILE), '{not json', 'utf-8');
    await writeManifest(path.join(root, 'corrupt-parent', 'valid-child'), 'corrupt-parent/valid-child');

    // Deeper than MAX_WORKSPACE_ID_SEGMENTS must be skipped.
    const tooDeep = path.join(root, ...Array.from({ length: MAX_WORKSPACE_ID_SEGMENTS + 1 }, (_, i) => `d${i}`));
    await writeManifest(tooDeep, 'too-deep');

    const expected = await expectedDepthFirstIds(root, MAX_WORKSPACE_ID_SEGMENTS + 1);
    const found = await listWorkspaces(root);
    const ids = found.map((ws) => ws.id);
    expect(ids).toEqual(expected);
    expect(ids).not.toContain('nested-ignored');
    expect(ids).not.toContain('too-deep');
  });

  it('preserves depth-first folder order with nested workspaces interleaved between top-level ones', async () => {
    await writeManifest(path.join(root, 'alpha'), 'alpha');
    await writeManifest(path.join(root, 'group', 'inner-a'), 'group/inner-a');
    await writeManifest(path.join(root, 'group', 'inner-b'), 'group/inner-b');
    await writeManifest(path.join(root, 'zeta'), 'zeta');

    // Force earlier/nested reads to finish after later top-level reads.
    readdirTracker.delayBySuffix.set(`${path.sep}alpha`, 25);
    readdirTracker.delayBySuffix.set(`${path.sep}group`, 15);
    readdirTracker.delayBySuffix.set(`${path.sep}inner-a`, 20);
    readdirTracker.delayBySuffix.set(`${path.sep}zeta`, 1);

    const expected = await expectedDepthFirstIds(root, MAX_WORKSPACE_ID_SEGMENTS + 1);
    const found = await listWorkspaces(root);
    const ids = found.map((ws) => ws.id);

    expect(ids).toEqual(expected);
    // Confirm the nested workspaces stay at `group`'s slot, not appended after all top-level ones.
    const rootOrder = (await fs.readdir(root, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name);
    expect(ids).toEqual(rootOrder.flatMap((name) => (name === 'group'
      ? expected.filter((id) => id.startsWith('group/'))
      : [name])));
  });

  it('returns empty array for a missing root directory', async () => {
    await expect(listWorkspaces(path.join(root, 'does-not-exist'))).resolves.toEqual([]);
  });

  it('bounds concurrent directory reads to LIST_WORKSPACES_CONCURRENCY', async () => {
    const count = LIST_WORKSPACES_CONCURRENCY * 2 + 4;
    for (let i = 0; i < count; i += 1) {
      await writeManifest(path.join(root, `ws-${String(i).padStart(2, '0')}`), `ws-${String(i).padStart(2, '0')}`);
    }

    readdirTracker.track = true;
    const found = await listWorkspaces(root);
    expect(found).toHaveLength(count);
    expect(readdirTracker.peak).toBeGreaterThan(1);
    expect(readdirTracker.peak).toBeLessThanOrEqual(LIST_WORKSPACES_CONCURRENCY);
  });
});
