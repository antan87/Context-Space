import { createRequire } from 'node:module';
import { REGISTERED_SERVER_NAMES } from '../../acp-mcp-config.js';
import { classifyInstalledAgentError, detectCodexCliStatus, hasCodexAuthEnv } from '../../../harnesses/cliAvailability.js';
import { HARNESSES } from '../../../harnesses/registry.js';
import { findBridged } from '../launch.js';
import type { ChatHarness } from '../types.js';
import { readCodexQuota } from './codex-quota.js';

const require = createRequire(import.meta.url);

export const codex: ChatHarness = {
  name: HARNESSES.codex.name,
  loginCommand: `${HARNESSES.codex.binary} login`,
  editMode: { from: 'read-only', to: 'workspace-write' },
  skillPrefix: '$',
  subagentsReported: true,
  readQuota: readCodexQuota,
  accountQuota: { read: readCodexQuota },
  turnLongAllowIds: ['allow_permissions_turn', 'allow_permissions_turn_strict_auto_review'],
  find: (ctx, checkSignIn) => findBridged('codex', 'CODEX_PATH', () => require.resolve('@agentclientprotocol/codex-acp'), ctx,
    checkSignIn ? async (launch, probe) => detectCodexCliStatus({
      hasBinary: true,
      env: launch.env,
      loginStatus: hasCodexAuthEnv(launch.env) ? undefined : await probe(launch, ['login', 'status']),
    }) : undefined),
  mcp: {
    processEnv(env) {
      // Parents' environment is dropped for registered servers. Disable ContextSpace
      // registrations at session precedence so only the capped session server runs.
      const config = JSON.parse(env.CODEX_CONFIG || '{}');
      const mcpServers = { ...config.mcp_servers };
      for (const name of REGISTERED_SERVER_NAMES) {
        // Even a disabled entry needs a valid transport.
        mcpServers[name] = { command: process.execPath, args: ['--version'], enabled: false };
        for (const key of Object.keys(config)) {
          if (key === `mcp_servers.${name}` || key.startsWith(`mcp_servers.${name}.`)) delete config[key];
        }
      }
      return { ...env, CODEX_CONFIG: JSON.stringify({ ...config, mcp_servers: mcpServers }) };
    },
  },
  explainError: (error) => classifyInstalledAgentError('codex', error),
};
