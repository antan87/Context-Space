import * as fs from 'node:fs';
import * as path from 'node:path';
import type { AgentRole } from './mcp-roles.js';
import { BRAND_NAME } from '../utils/constants.js';
import { findPackageRoot } from '../utils/package-root.js';

export interface LocalMcpServerConfig {
  command: string;
  args: string[];
}

/**
 * Resolves the path to the local CLI build entrypoint (`dist/index.js`).
 * This avoids supply-chain risks from unpinned `npx` downloads and ensures
 * harness sessions run against the exact local package version.
 */
export function getLocalCliEntry(distIndexOverride?: string): string {
  const packageDir = findPackageRoot(import.meta.url, 2);
  const distIndex = distIndexOverride ?? path.join(packageDir, 'dist', 'index.js');

  if (!fs.existsSync(distIndex)) {
    throw new Error(
      `${BRAND_NAME} CLI entrypoint not found at ${distIndex}. Run "npm run build:backend" before starting agent sessions.`,
    );
  }

  return distIndex;
}

/**
 * Constructs a local MCP server configuration for an agent session.
 */
export function getLocalMcpServerConfig(
  workspacePath: string,
  role: AgentRole = 'developer',
): LocalMcpServerConfig {
  return {
    command: process.execPath,
    args: [getLocalCliEntry(), 'mcp', 'run', workspacePath, '--role', role],
  };
}
