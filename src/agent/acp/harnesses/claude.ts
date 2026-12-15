import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { REGISTERED_SERVER_NAMES } from '../../acp-mcp-config.js';
import { classifyInstalledAgentError, detectClaudeCliStatus, hasClaudeAuthEnv } from '../../cliAvailability.js';
import { HARNESSES } from '../../../harnesses/registry.js';
import { findBridged } from '../launch.js';
import type { ChatHarness } from '../types.js';

const require = createRequire(import.meta.url);
const bridgeEntry = () => join(dirname(require.resolve('@agentclientprotocol/claude-agent-acp/package.json')), 'dist', 'index.js');

export const claude: ChatHarness = {
  name: 'Claude',
  loginCommand: `${HARNESSES.claude.binary} /login`,
  editMode: { from: 'default', to: 'acceptEdits' },
  skillPrefix: '/',
  find: (ctx, checkSignIn) => findBridged('claude', 'CLAUDE_CODE_EXECUTABLE', bridgeEntry, ctx,
    checkSignIn ? async (launch, probe) => detectClaudeCliStatus({
      hasBinary: true,
      env: launch.env,
      authStatus: hasClaudeAuthEnv(launch.env) ? undefined : await probe(launch, ['auth', 'status', '--json']),
    }) : undefined),
  mcp: {
    sessionMeta: () => ({ claudeCode: { options: {
      disallowedTools: REGISTERED_SERVER_NAMES.map((name) => `mcp__${name}`),
      mcpServersDelivery: 'argv',
    } } }),
  },
  explainError: (error) => classifyInstalledAgentError('claude', error),
};
