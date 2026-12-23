import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { getDefaultConfig } from '../core/workspace/config.js';
import { MCP_ROLE_CEILING_CAPABILITY, MCP_ROLE_CEILING_ENV } from '../utils/constants.js';
import { createMcpServer, resolveMcpExecutionRole, resolveMcpWorkspacePath, startMcpServer } from './server.js';
import { AGENT_ROLES } from '../agent/mcp-roles.js';
import { enabledTools } from './tools.js';

describe('MCP server execution policy', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('fails closed on an invalid ceiling', () => {
    vi.stubEnv(MCP_ROLE_CEILING_ENV, '');
    expect(() => createMcpServer({ role: 'interactive' })).toThrow(/invalid MCP execution role/i);
  });

  it.each(AGENT_ROLES)('applies the review ceiling when a server starts as %s', async (role) => {
    vi.stubEnv(MCP_ROLE_CEILING_ENV, 'review');
    const server = createMcpServer({ role, allowList: ['*'] });
    const client = new Client({ name: 'ceiling-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getServerCapabilities()?.experimental?.[MCP_ROLE_CEILING_CAPABILITY]).toEqual({ role: 'review' });
      const { tools } = await client.listTools();
      const config = getDefaultConfig();
      const reviewNames = enabledTools(config, 'review').map((tool) => tool.name);
      expect(tools.map((tool) => tool.name)).toEqual(enabledTools(config, role)
        .map((tool) => tool.name).filter((name) => reviewNames.includes(name)));
      const denied = await client.callTool({ name: 'change_plan', arguments: {} });
      expect(denied).toMatchObject({
        isError: true,
        content: [{ text: 'Tool not found or denied by execution policy: change_plan' }],
      });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('keeps the existing interactive list and dispatch with no ceiling', async () => {
    vi.stubEnv(MCP_ROLE_CEILING_ENV, undefined);
    const server = createMcpServer({ role: 'interactive' });
    const client = new Client({ name: 'no-ceiling-test', version: '1' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    try {
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      expect(client.getServerCapabilities()?.experimental?.[MCP_ROLE_CEILING_CAPABILITY]).toBeUndefined();
      const { tools } = await client.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(enabledTools(getDefaultConfig(), 'interactive').map((tool) => tool.name));
      expect(tools.map((tool) => tool.name)).toContain('change_plan');
      // Invalid arguments reach schema validation, which runs before any workspace change.
      const result = await client.callTool({ name: 'change_plan', arguments: {} });
      expect(result).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('ops') }] });
    } finally {
      await client.close();
      await server.close();
    }
  });

  it('rejects an unknown runtime role before starting a transport', async () => {
    await expect(startMcpServer({ role: 'reviewer' })).rejects.toThrow(/invalid MCP execution role/i);
  });

  it('defaults an omitted execution role to the least-privilege read-only surface', () => {
    expect(resolveMcpExecutionRole(undefined)).toBe('readonly');
    expect(resolveMcpExecutionRole('interactive')).toBe('interactive');
    expect(() => resolveMcpExecutionRole('reviewer')).toThrow(/invalid MCP execution role/i);
  });

  it('rejects a workspace ID that escapes through a symlink or Windows junction', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-mcp-containment-'));
    const workspacesDir = path.join(root, 'workspaces');
    const outside = path.join(root, 'outside');
    await Promise.all([fs.mkdir(workspacesDir), fs.mkdir(outside)]);
    const linked = path.join(workspacesDir, 'linked-workspace');
    await fs.symlink(outside, linked, process.platform === 'win32' ? 'junction' : 'dir');
    const config = { workspacesDir } as any;
    try {
      await expect(resolveMcpWorkspacePath(undefined, config, { workspaceId: 'linked-workspace' }))
        .rejects.toThrow(/linked path/i);
      const local = path.join(workspacesDir, 'local-workspace');
      await fs.mkdir(local);
      await expect(resolveMcpWorkspacePath(undefined, config, { workspaceId: 'local-workspace' }))
        .resolves.toBe(await fs.realpath(local));
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  describe('a server bound to a workspace', () => {
    async function withWorkspaces(run: (dirs: { config: any; bound: string; other: string; workspacesDir: string }) => Promise<void>) {
      const root = await fs.mkdtemp(path.join(os.tmpdir(), 'nexusflow-mcp-bound-'));
      const workspacesDir = path.join(root, 'workspaces');
      const bound = path.join(workspacesDir, 'bound-workspace');
      const other = path.join(workspacesDir, 'other-workspace');
      await Promise.all([fs.mkdir(bound, { recursive: true }), fs.mkdir(other, { recursive: true })]);
      try {
        await run({ config: { workspacesDir }, bound, other: await fs.realpath(other), workspacesDir });
      } finally {
        await fs.rm(root, { recursive: true, force: true });
      }
    }

    it('uses the bound workspace when no workspaceId is given', () => withWorkspaces(async ({ config, bound }) => {
      await expect(resolveMcpWorkspacePath(bound, config, {}, 'interactive')).resolves.toBe(bound);
      await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: '' }, 'developer')).resolves.toBe(bound);
    }));

    it('accepts its own workspace ID for every role', () => withWorkspaces(async ({ config, bound }) => {
      for (const role of ['interactive', 'developer', 'readonly'] as const) {
        await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'bound-workspace' }, role)).resolves.toBe(bound);
      }
    }));

    it('lets interactive and full sessions address another workspace instead of silently using the bound one', () =>
      withWorkspaces(async ({ config, bound, other }) => {
        await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'other-workspace' }, 'interactive')).resolves.toBe(other);
        await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'other-workspace' }, 'full')).resolves.toBe(other);
      }));

    it.each(['developer', 'review', 'ci', 'readonly', undefined] as const)(
      'rejects another workspace for role %s rather than acting on the bound one',
      (role) => withWorkspaces(async ({ config, bound }) => {
        await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'other-workspace' }, role))
          .rejects.toThrow(/bound to workspace "bound-workspace".*cannot act on workspace "other-workspace"/);
      }),
    );

    it('reports an unknown workspace instead of falling back to the bound one', () => withWorkspaces(async ({ config, bound }) => {
      await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'missing-workspace' }, 'interactive'))
        .rejects.toThrow(/"missing-workspace" was not found/);
    }));

    it('keeps rejecting IDs that escape the workspaces directory', () => withWorkspaces(async ({ config, bound, workspacesDir }) => {
      await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: '../outside' }, 'full')).rejects.toThrow(/outside the workspaces directory/);
      const outside = path.join(path.dirname(workspacesDir), 'outside');
      await fs.mkdir(outside);
      await fs.symlink(outside, path.join(workspacesDir, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
      await expect(resolveMcpWorkspacePath(bound, config, { workspaceId: 'linked' }, 'full')).rejects.toThrow(/linked path/);
    }));
  });
});
