import type { McpServer } from '@agentclientprotocol/sdk/unstable';
import { customHomeEnv } from '../utils/brand-config.js';
import {
  MCP_ADAPTER_SERVER_NAME, LEGACY_MCP_ADAPTER_SERVER_NAME, MCP_SERVER_NAME, LEGACY_MCP_SERVER_NAME,
  MCP_ROLE_CEILING_ENV,
} from '../utils/constants.js';
import type { AgentRole } from './mcp-roles.js';
import { getLocalMcpServerConfig } from './mcp-config.js';

// Keep the session server under a separate name. Codex ACP can drop a server
// from session/new when a config layer already defines that name.
export const SESSION_SERVER_NAME = `${MCP_ADAPTER_SERVER_NAME}-session`;

/** The server the chat hands the agent: ContextSpace's tools for this workspace. */
export function isContextSpaceSessionServer(name: string): boolean {
  return name === SESSION_SERVER_NAME;
}
export const REGISTERED_SERVER_NAMES = [
  MCP_SERVER_NAME, LEGACY_MCP_SERVER_NAME, MCP_ADAPTER_SERVER_NAME, LEGACY_MCP_ADAPTER_SERVER_NAME,
];

export function getAcpMcpServer(workspacePath: string, role: AgentRole, extraEnv?: Record<string, string>): McpServer {
  const env = {
    ...customHomeEnv(),
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    ...(extraEnv ?? {}),
    [MCP_ROLE_CEILING_ENV]: role,
  };
  return {
    name: SESSION_SERVER_NAME,
    ...getLocalMcpServerConfig(workspacePath, role),
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  };
}

export function applyAcpMcpProcessEnv(
  env: NodeJS.ProcessEnv,
  role: AgentRole,
  processEnv?: (env: NodeJS.ProcessEnv) => NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  return { ...(processEnv ? processEnv(env) : env), [MCP_ROLE_CEILING_ENV]: role };
}
