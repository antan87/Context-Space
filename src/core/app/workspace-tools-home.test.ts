import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { parse, stringify } from 'smol-toml';
import { BRAND_CONFIG } from '../../utils/constants.js';
import { generateWorkspaceTools } from './workspace-tools.js';

// The generated MCP configs carry a home chosen by CONTEXTSPACE_HOME (or NEXUSFLOW_HOME), so the server an assistant
// starts uses the same home as the CLI; Codex drops variables a config does not declare. The default home adds nothing.
let root: string;
let customHome: string;
const saved = { cs: process.env.CONTEXTSPACE_HOME, nf: process.env.NEXUSFLOW_HOME };
const runtime = { command: process.execPath, entry: path.resolve('dist/index.js') };
const name = BRAND_CONFIG.mcp.serverName;
const args = () => [runtime.entry, 'mcp', 'run', root, '--role', 'interactive'];
const read = (file: string) => fs.readFile(path.join(root, file), 'utf8');

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-tools-home-'));
  customHome = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-custom-home-'));
  delete process.env.CONTEXTSPACE_HOME;
  delete process.env.NEXUSFLOW_HOME;
});
afterEach(async () => {
  if (saved.cs === undefined) delete process.env.CONTEXTSPACE_HOME; else process.env.CONTEXTSPACE_HOME = saved.cs;
  if (saved.nf === undefined) delete process.env.NEXUSFLOW_HOME; else process.env.NEXUSFLOW_HOME = saved.nf;
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(customHome, { recursive: true, force: true });
});

it('passes a CONTEXTSPACE_HOME that is not the default to the server in .mcp.json and .codex/config.toml', async () => {
  process.env.CONTEXTSPACE_HOME = customHome;
  await generateWorkspaceTools(root, ['claude', 'codex'], runtime);

  expect(JSON.parse(await read('.mcp.json')).mcpServers[name]).toEqual({ command: runtime.command, args: args(), env: { CONTEXTSPACE_HOME: customHome } });
  const toml = await read('.codex/config.toml');
  expect(toml).toContain(`[mcp_servers.${name}.env]`);
  expect((parse(toml).mcp_servers as Record<string, { env?: unknown }>)[name]!.env).toEqual({ CONTEXTSPACE_HOME: customHome });
});

it('passes a home chosen by NEXUSFLOW_HOME on as CONTEXTSPACE_HOME', async () => {
  process.env.NEXUSFLOW_HOME = customHome;
  await generateWorkspaceTools(root, ['claude', 'codex'], runtime);

  expect(JSON.parse(await read('.mcp.json')).mcpServers[name].env).toEqual({ CONTEXTSPACE_HOME: customHome });
  expect((parse(await read('.codex/config.toml')).mcp_servers as Record<string, { env?: unknown }>)[name]!.env).toEqual({ CONTEXTSPACE_HOME: customHome });
});

it('keeps it next to ELECTRON_RUN_AS_NODE for the desktop runtime', async () => {
  process.env.CONTEXTSPACE_HOME = customHome;
  await generateWorkspaceTools(root, ['claude'], { ...runtime, electron: true });
  expect(JSON.parse(await read('.mcp.json')).mcpServers[name].env).toEqual({ ELECTRON_RUN_AS_NODE: '1', CONTEXTSPACE_HOME: customHome });
});

// The rule: carry the home exactly when it differs from the one the server would pick with no variable set.
describe('a legacy home chosen on purpose', () => {
  let fakeHome: string;
  const savedHome = { home: process.env.HOME, profile: process.env.USERPROFILE };
  beforeEach(async () => {
    fakeHome = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-user-home-'));
    // os.homedir() reads HOME on POSIX and USERPROFILE on Windows.
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    await fs.mkdir(path.join(fakeHome, BRAND_CONFIG.files.configDir.legacy));
  });
  afterEach(async () => {
    if (savedHome.home === undefined) delete process.env.HOME; else process.env.HOME = savedHome.home;
    if (savedHome.profile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = savedHome.profile;
    await fs.rm(fakeHome, { recursive: true, force: true });
  });

  it('is passed on when ~/.contextspace exists too, since the server would pick that one', async () => {
    await fs.mkdir(path.join(fakeHome, BRAND_CONFIG.files.configDir.primary));
    const legacy = path.join(fakeHome, BRAND_CONFIG.files.configDir.legacy);
    process.env.NEXUSFLOW_HOME = legacy;
    await generateWorkspaceTools(root, ['claude', 'codex'], runtime);

    expect(JSON.parse(await read('.mcp.json')).mcpServers[name].env).toEqual({ CONTEXTSPACE_HOME: legacy });
    expect((parse(await read('.codex/config.toml')).mcp_servers as Record<string, { env?: unknown }>)[name]!.env).toEqual({ CONTEXTSPACE_HOME: legacy });
  });

  it('adds nothing when it is the only home, since the server picks it anyway', async () => {
    process.env.NEXUSFLOW_HOME = path.join(fakeHome, BRAND_CONFIG.files.configDir.legacy);
    await generateWorkspaceTools(root, ['claude', 'codex'], runtime);

    expect(await read('.mcp.json')).toBe(`${JSON.stringify({ mcpServers: { [name]: { command: runtime.command, args: args() } } }, null, 2)}\n`);
    expect(await read('.codex/config.toml')).toBe(stringify({ mcp_servers: { [name]: { command: runtime.command, args: args() } } }));
  });
});

it.each([
  ['no variable', () => undefined],
  ['CONTEXTSPACE_HOME set to the default home', () => { process.env.CONTEXTSPACE_HOME = path.join(os.homedir(), BRAND_CONFIG.files.configDir.primary); }],
])('writes the same bytes as before with the default home (%s)', async (_label, setUp) => {
  setUp();
  await generateWorkspaceTools(root, ['claude', 'codex'], runtime);

  expect(await read('.mcp.json')).toBe(`${JSON.stringify({ mcpServers: { [name]: { command: runtime.command, args: args() } } }, null, 2)}\n`);
  expect(await read('.codex/config.toml')).toBe(stringify({ mcp_servers: { [name]: { command: runtime.command, args: args() } } }));
});
