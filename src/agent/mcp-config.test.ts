import { describe, expect, it } from 'vitest';
import { getLocalCliEntry, getLocalMcpServerConfig } from './mcp-config.js';
import { applyAcpMcpProcessEnv } from './acp-mcp-config.js';
import { CHAT_HARNESSES } from './acp/catalogue.js';
import { MCP_ROLE_CEILING_ENV } from '../utils/constants.js';

describe('Local MCP Server Config Helper', () => {
  it('resolves the local CLI entry path', () => {
    const entry = getLocalCliEntry();
    expect(entry).toContain('dist');
    expect(entry.endsWith('index.js')).toBe(true);
  });

  it('builds a local MCP configuration with node executable and role flag', () => {
    const config = getLocalMcpServerConfig('/workspace/path', 'developer');
    expect(config.command).toBe(process.execPath);
    expect(config.args).toContain('mcp');
    expect(config.args).toContain('run');
    expect(config.args).toContain('/workspace/path');
    expect(config.args).toContain('--role');
    expect(config.args).toContain('developer');
  });

  it('throws helpful remediation error when dist/index.js is missing', () => {
    expect(() => getLocalCliEntry('/non/existent/dist/index.js')).toThrow(/Run "npm run build:backend"/);
  });

  it('blocks the registered ContextSpace servers, and nothing else, in Claude session options', () => {
    expect(CHAT_HARNESSES.claude.mcp?.sessionMeta?.()).toEqual({
      claudeCode: { options: {
        disallowedTools: ['mcp__contextspace-mcp', 'mcp__nexusflow-mcp', 'mcp__contextspace', 'mcp__nexusflow'],
        mcpServersDelivery: 'argv',
        settings: { deniedMcpServers: [
          { serverName: 'contextspace-mcp' }, { serverName: 'nexusflow-mcp' }, { serverName: 'contextspace' }, { serverName: 'nexusflow' },
        ] },
        settingsDelivery: 'argv',
      } },
    });
  });

  it('disables Codex registrations for the session, including flat config overrides', () => {
    const config = {
      model: 'custom',
      'mcp_servers.contextspace-mcp.enabled': true,
      'mcp_servers.nexusflow': { command: 'ctxspace' },
      mcp_servers: { external: { command: 'other' } },
    };
    const input = { CODEX_CONFIG: JSON.stringify(config), [MCP_ROLE_CEILING_ENV]: 'developer' };
    const env = applyAcpMcpProcessEnv(input, 'review', CHAT_HARNESSES.codex.mcp?.processEnv);
    expect(env[MCP_ROLE_CEILING_ENV]).toBe('review');
    const actual = JSON.parse(env.CODEX_CONFIG!);
    const disabled = { command: process.execPath, args: ['--version'], enabled: false };
    expect(actual).toEqual({
      model: 'custom',
      mcp_servers: {
        ...config.mcp_servers,
        'contextspace-mcp': disabled,
        'nexusflow-mcp': disabled,
        contextspace: disabled,
        nexusflow: disabled,
      },
    });
    expect(JSON.parse(input.CODEX_CONFIG)).toEqual(config);
  });
});
