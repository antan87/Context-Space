import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { execa } from 'execa';
import { ENGINE_NPM_PACKAGE, LEGACY_ENGINE_NPM_PACKAGE, MCP_ROLE_CEILING_CAPABILITY, MCP_ROLE_CEILING_ENV } from '../utils/constants.js';
import { runtimeVersion } from '../core/app/workspace-tools.js';
import { getErrorCode } from '../utils/errors.js';
import { REGISTERED_SERVER_NAMES } from './acp-mcp-config.js';

const REVIEW_CEILING = 'review';
const LAUNCHER_NAMES = new Set(['ctxspace', 'contextspace', 'nexusflow']);
const ENGINE_PACKAGES = [ENGINE_NPM_PACKAGE, LEGACY_ENGINE_NPM_PACKAGE].filter(Boolean);
const CHECK_TIMEOUT_MS = 5_000;
const UPDATE_REGISTRATION = 'Update ContextSpace and replace its Antigravity MCP registration with the current ctxspace mcp run command, then try the reviewer again.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isString(value: unknown): value is string {
  return typeof value === 'string';
}

/**
 * Antigravity accepts comments and trailing commas in its MCP files, so read
 * them the same way: drop line and block comments and commas before } or ],
 * leaving string contents untouched.
 */
export function parseLenientJson(raw: string): unknown {
  return JSON.parse(dropTrailingCommas(dropComments(raw)));
}

/** Copy a JSON string literal starting at `i`; returns the index after it. */
function skipString(raw: string, i: number): number {
  let j = i + 1;
  while (j < raw.length && raw[j] !== '"') j += raw[j] === '\\' ? 2 : 1;
  return j + 1;
}

function dropComments(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '"') { const j = skipString(raw, i); out += raw.slice(i, j); i = j; }
    else if (raw.startsWith('//', i)) { while (i < raw.length && raw[i] !== '\n') i++; }
    else if (raw.startsWith('/*', i)) { const e = raw.indexOf('*/', i + 2); i = e === -1 ? raw.length : e + 2; out += ' '; }
    else out += raw[i++];
  }
  return out;
}

function dropTrailingCommas(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length;) {
    if (raw[i] === '"') { const j = skipString(raw, i); out += raw.slice(i, j); i = j; continue; }
    if (raw[i] === ',') {
      let j = i + 1;
      while (j < raw.length && /\s/.test(raw[j])) j++;
      if (raw[j] === '}' || raw[j] === ']') { i++; continue; }
    }
    out += raw[i++];
  }
  return out;
}

async function readRegistry(file: string): Promise<Record<string, unknown>> {
  const raw = await readFile(file, 'utf8').catch((error: unknown) => {
    if (getErrorCode(error) === 'ENOENT') return '';
    throw error;
  });
  if (!raw.trim()) return {};
  const registry: unknown = parseLenientJson(raw);
  if (!isRecord(registry)) throw new Error('Invalid Antigravity MCP configuration');
  if (registry.mcpServers === undefined) return {};
  if (!isRecord(registry.mcpServers)) throw new Error('Invalid Antigravity MCP server list');
  return registry.mcpServers;
}

export async function isContextSpaceRegistration(name: string, definition: unknown, cwd: string = process.cwd()): Promise<boolean> {
  if (REGISTERED_SERVER_NAMES.some((registered) => registered === name.toLowerCase())) return true;
  if (!isRecord(definition)) return false;
  // A renamed registration counts only when its launcher is ContextSpace: the
  // CLI itself, the npm package, or an entry script whose package.json names
  // ContextSpace, followed by `mcp run`. A product word in a folder path alone
  // (a file server pointed at ~/Dev/NexusFlow) does not count.
  const args = Array.isArray(definition.args) ? definition.args.filter(isString) : [];
  const command = isString(definition.command) ? definition.command : '';
  const launcherName = path.basename(command.replace(/\\/g, '/')).toLowerCase().replace(/\.(cmd|exe|ps1|bat)$/, '');
  if (LAUNCHER_NAMES.has(launcherName)) return true;
  const at = args.findIndex((arg, i) => arg === 'mcp' && args[i + 1] === 'run');
  if (at < 1) return false;
  const launched = args[at - 1];
  if (ENGINE_PACKAGES.some((pkg) => launched === pkg || launched.startsWith(`${pkg}@`))) return true;
  if (!/\.[cm]?js$/i.test(launched)) return false;
  // Resolve exactly as the probe below launches it: the server's cwd, relative to the review's.
  const entry = path.resolve(cwd, isString(definition.cwd) ? definition.cwd : cwd, launched);
  return (await runtimeVersion(entry).catch(() => undefined)) !== undefined;
}

async function checkRegistration(definition: unknown, cwd: string): Promise<void> {
  if (isRecord(definition) && definition.disabled === true) return;
  if (!isRecord(definition) || !isString(definition.command)
    || definition.serverUrl !== undefined || definition.url !== undefined) throw new Error();
  const args = definition.args ?? [];
  const env = definition.env ?? {};
  const serverCwd = definition.cwd ?? cwd;
  if (!Array.isArray(args) || !args.every(isString) || !isRecord(env)
    || !Object.values(env).every(isString) || !isString(serverCwd)) throw new Error();
  // Antigravity applies per-server env over its inherited environment.
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === MCP_ROLE_CEILING_ENV && value !== REVIEW_CEILING) throw new Error();
  }

  const inherited = Object.fromEntries(
    Object.entries(process.env).filter((entry): entry is [string, string] => isString(entry[1])),
  );
  const transport = new StdioClientTransport({
    command: definition.command,
    args,
    cwd: path.resolve(cwd, serverCwd),
    env: { ...inherited, FORCE_COLOR: '0', CTXSPACE_HARNESS: 'antigravity', ...env, [MCP_ROLE_CEILING_ENV]: REVIEW_CEILING },
    stderr: 'ignore',
  });
  const client = new Client({ name: 'ContextSpace', version: '1' });
  try {
    await client.connect(transport, { timeout: CHECK_TIMEOUT_MS });
    const ceiling = client.getServerCapabilities()?.experimental?.[MCP_ROLE_CEILING_CAPABILITY];
    if (!isRecord(ceiling) || ceiling.role !== REVIEW_CEILING) throw new Error();
  } finally {
    await client.close();
  }
}

async function checkRegistry(file: string, cwd: string): Promise<void> {
  for (const [name, definition] of Object.entries(await readRegistry(file))) {
    if (await isContextSpaceRegistration(name, definition, cwd)) await checkRegistration(definition, cwd);
  }
}

export async function checkAntigravityReviewRegistrations(executable: string, cwd: string): Promise<void> {
  try {
    const profile = path.join(homedir(), '.gemini');
    await checkRegistry(path.join(profile, 'config', 'mcp_config.json'), cwd);
    await checkRegistry(path.join(profile, 'antigravity-cli', 'mcp_config.json'), cwd);
    let directory = path.resolve(cwd);
    while (true) {
      await checkRegistry(path.join(directory, '.agents', 'mcp_config.json'), cwd);
      const parent = path.dirname(directory);
      if (parent === directory) break;
      directory = parent;
    }

    // Let Antigravity resolve enabled plugins, including plugins registered outside its profile.
    const { stdout } = await execa(executable, ['plugin', 'list', '--json'], { cwd, timeout: CHECK_TIMEOUT_MS });
    const plugins: unknown = JSON.parse(stdout);
    if (!Array.isArray(plugins)) throw new Error();
    for (const plugin of plugins) {
      if (!isRecord(plugin) || typeof plugin.enabled !== 'boolean' || !isString(plugin.path)) throw new Error();
      if (plugin.enabled) await checkRegistry(path.join(plugin.path, 'mcp_config.json'), cwd);
    }
  } catch {
    // Do not surface command output or registry contents, which may contain secrets.
    throw new Error(UPDATE_REGISTRATION);
  }
}
