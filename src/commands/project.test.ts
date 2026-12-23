import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as projects from '../core/workspace/projects.js';
import { projectAddCommand, projectListCommand, projectShowCommand } from './project.js';
import type { Project } from '../types.js';

vi.mock('../core/workspace/projects.js');

const project: Project = {
  id: 'p',
  name: 'p',
  repos: [
    { path: '/dev/ledger-service', defaultBranch: 'main' },
    { path: '/dev/ledger-sdk', defaultBranch: '' },
  ],
  createdAt: '2026-12-04T00:00:00.000Z',
  updatedAt: '2026-12-04T00:00:00.000Z',
};

describe('project commands print repos readably', () => {
  let logs: string[];

  beforeEach(() => {
    vi.clearAllMocks();
    logs = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logs.push(args.join(' ')); });
    vi.mocked(projects.loadProjects).mockResolvedValue([project]);
    vi.mocked(projects.getProject).mockResolvedValue(project);
    vi.mocked(projects.createProject).mockResolvedValue(project);
  });

  afterEach(() => { vi.restoreAllMocks(); });

  function expectRepoLines(): void {
    const out = logs.join('\n');
    expect(out).not.toContain('[object Object]');
    expect(out).toContain('ledger-service  /dev/ledger-service  (base: main)');
    // No base branch known: name and path only.
    expect(out).toMatch(/ledger-sdk {2}\/dev\/ledger-sdk$/m);
  }

  it('project add', async () => {
    await projectAddCommand({ name: 'p', repos: ['/dev/ledger-service', '/dev/ledger-sdk'] });
    expectRepoLines();
  });

  it('project list', async () => {
    await projectListCommand();
    expectRepoLines();
  });

  it('project show', async () => {
    await projectShowCommand('p');
    expectRepoLines();
  });
});
