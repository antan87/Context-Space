import type { McpServer } from '@agentclientprotocol/sdk';
import { customHomeEnv } from '../core/brand-config.js';
import {
  MCP_ADAPTER_SERVER_NAME, LEGACY_MCP_ADAPTER_SERVER_NAME, MCP_SERVER_NAME, LEGACY_MCP_SERVER_NAME,
  MCP_ROLE_CEILING_ENV,
} from '../core/constants.js';
import type { AgentRole } from '../mcp/tools.js';
import { getLocalMcpServerConfig } from './mcp-config.js';

// Keep the session server under a separate name. Codex ACP can drop a server
// from session/new when a config layer already defines that name.
const SESSION_SERVER_NAME = `${MCP_ADAPTER_SERVER_NAME}-session`;
export const REGISTERED_SERVER_NAMES = [
  MCP_SERVER_NAME, LEGACY_MCP_SERVER_NAME, MCP_ADAPTER_SERVER_NAME, LEGACY_MCP_ADAPTER_SERVER_NAME,
];

export function getAcpMcpServer(workspacePath: string, role: AgentRole): McpServer {
  const env = {
    ...customHomeEnv(),
    ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
    [MCP_ROLE_CEILING_ENV]: role,
  };
  return {
    name: SESSION_SERVER_NAME,
    ...getLocalMcpServerConfig(workspacePath, role),
    env: Object.entries(env).map(([name, value]) => ({ name, value })),
  };
}

export function acpMcpSessionMeta(harness: string | undefined) {
  if (harness !== 'claude') return {};
  return {
    _meta: { claudeCode: { options: {
      disallowedTools: REGISTERED_SERVER_NAMES.map((name) => `mcp__${name}`),
      mcpServersDelivery: 'argv',
    } } },
  };
}

export function acpMcpProcessEnv(harness: string | undefined, role: AgentRole): NodeJS.ProcessEnv {
  const env = { [MCP_ROLE_CEILING_ENV]: role };
  if (harness !== 'codex') return env;
  // Codex drops the parent's environment when starting registered MCP
  // servers. Disable ContextSpace registrations at session config precedence.
  const config = JSON.parse(process.env.CODEX_CONFIG || '{}');
  const mcpServers = { ...config.mcp_servers };
  for (const name of REGISTERED_SERVER_NAMES) {
    // Codex requires a valid transport even for a disabled entry. Supply an
    // inert command so this also works when the name was never registered.
    mcpServers[name] = { command: process.execPath, args: ['--version'], enabled: false };
    for (const key of Object.keys(config)) {
      if (key === `mcp_servers.${name}` || key.startsWith(`mcp_servers.${name}.`)) delete config[key];
    }
  }
  return { ...env, CODEX_CONFIG: JSON.stringify({ ...config, mcp_servers: mcpServers }) };
}
