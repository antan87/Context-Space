/**
 * @module harnesses/cliAvailability
 * Whether a local CLI agent can actually be driven headlessly.
 *
 * The CLI providers previously reported `isConfigured: () => true` with the note
 * "assume the CLI is installed". That advertises a working provider in the UI even
 * when it cannot run, so a chat opens, the first turn fails, and the message the
 * user sees is whatever the CLI happened to print.
 *
 * Provider-owned status commands are the source of truth. In particular,
 * NexusFlow must not infer Claude login from private credential-file shapes:
 * newer installations may use a keychain or host-managed subscription login.
 *
 * Status probes run asynchronously with in-flight coalescing, short negative
 * caching, and process-tree termination on timeout so the event loop never
 * stalls. Probe output is reduced to a closed setup state so account and
 * credential details never cross the server boundary.
 */
import * as fsSync from 'node:fs';
import * as path from 'node:path';
import { posix, win32 } from 'node:path';
import { findPackageRoot } from '../utils/package-root.js';
import { DEFAULT_PROBE_TIMEOUT_MS, runProcessProbe, type ProcessProbeResult } from '../utils/process-probe.js';
import { findExecutable, getAugmentedPath, type FindExecutableFs } from '../utils/user-paths.js';
import { HARNESSES } from './registry.js';
export { findExecutable, getAugmentedPath };

export const CLI_PROBE_POSITIVE_TTL_MS = 5_000;
export const CLI_PROBE_NEGATIVE_TTL_MS = 1_000;
const STATUS_CACHE_MAX_ENTRIES = 64;

const PROBE_ENV_KEYS = [
  'PATH', 'Path', 'HOME', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  'CLAUDE_CODE_EXECUTABLE', 'CODEX_PATH',
  'COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN',
] as const;

export type InstalledAgent = 'claude' | 'codex';

interface CliLookupFs extends FindExecutableFs {
  readFileSync(filePath: string, encoding: 'utf8'): string;
  realpathSync?(filePath: string): string;
}

export interface AgentLaunch {
  /** Process executable to spawn (e.g. `claude.exe`, `node.exe`, `/usr/bin/claude`, or fallback `.cmd`). */
  command: string;
  /** Leading arguments before command args (e.g. `[cliJsPath]` when running a JS entry via Node). */
  args: string[];
  /** True only when launching an unresolved `.cmd`/`.bat` batch file on Windows. */
  shell: boolean;
}

export type AsyncProbeFn = (
  command: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; timeoutMs: number; shell: boolean },
) => Promise<Pick<ProcessProbeResult, 'exitCode' | 'stdout' | 'stderr' | 'error'>>;

export interface CliStatus {
  /** Whether a turn stands a chance of succeeding. */
  usable: boolean;
  /** User-facing explanation. Present whenever `usable` is false. */
  message?: string;
  setupIssue?: 'missing-cli' | 'signed-out' | 'probe-failed';
  recoveryCommand?: string;
  recoveryLabel?: string;
}

interface AgentLookupOptions {
  env?: NodeJS.ProcessEnv;
  /** Require a launch that the provider's SDK can spawn directly. */
  sdk?: boolean;
  /** Explicit SDK override, ahead of the provider environment variable and PATH. */
  explicitExecutable?: string;
  /** Overrides for fixture-based discovery and auth probes. */
  platform?: NodeJS.Platform;
  arch?: string;
  fs?: CliLookupFs;
  appRoots?: readonly string[];
}

export interface DetectOptions extends AgentLookupOptions {
  /** Skips the PATH scan when availability is already known. */
  hasBinary?: boolean;
  launch?: AgentLaunch;
  probeFn?: AsyncProbeFn;
  timeoutMs?: number;
  /** Bypasses cached status entries (still coalesces with an identical in-flight probe). */
  refresh?: boolean;
}

export interface ResolveInstalledAgentOptions extends AgentLookupOptions {
  home?: string;
  /** Set false when the caller supplied a scoped PATH. Defaults to true. */
  augmentPath?: boolean;
}

export interface ResolveInstalledAgentAsyncOptions extends ResolveInstalledAgentOptions {
  /** Also run the CLI's async auth status probe. Defaults to false. */
  requireUsable?: boolean;
  probeFn?: AsyncProbeFn;
  timeoutMs?: number;
  refresh?: boolean;
}

export interface ResolvedInstalledAgent {
  /**
   * Executable path for SDK / ACP env vars (`pathToClaudeCodeExecutable`,
   * `CLAUDE_CODE_EXECUTABLE`, `codexPathOverride`, `CODEX_PATH`).
   */
  executable: string | null;
  /** Direct spawn specification used by auth probes, CLI adapters, MCP Connect, and embedded terminal. */
  launch: AgentLaunch | null;
  path: string;
  status: CliStatus;
}

export interface CodexDetectOptions extends DetectOptions {
  /** Injected command outcome for deterministic tests. */
  loginStatus?: { exitCode: number | null; error?: string };
}

export interface ClaudeDetectOptions extends DetectOptions {
  /** Injected command outcome for deterministic tests. */
  authStatus?: { exitCode: number | null; stdout?: string; error?: string };
}

export interface CopilotDetectOptions extends DetectOptions {
  /** Injected command outcome for deterministic tests. */
  helpStatus?: { exitCode: number | null; output?: string; error?: string };
}

const defaultCliLookupFs: CliLookupFs = {
  statSync: (filePath) => fsSync.statSync(filePath),
  accessSync: (filePath, mode) => fsSync.accessSync(filePath, mode),
  readFileSync: (filePath, encoding) => fsSync.readFileSync(filePath, encoding),
  realpathSync: (filePath) => fsSync.realpathSync(filePath),
};

const DEFAULT_APP_ROOT = findPackageRoot(import.meta.url, 2);
let testAppRootsOverride: readonly string[] | null = null;

/** Test-only override for the app's own root directories whose `node_modules/.bin` entries are stripped. */
export function setAppRootsForTests(roots: readonly string[] | null): void {
  testAppRootsOverride = roots;
}

function getOwnAppRoots(): readonly string[] {
  if (testAppRootsOverride !== null) return testAppRootsOverride;
  const roots = [DEFAULT_APP_ROOT];
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (typeof resourcesPath === 'string' && resourcesPath) {
    roots.push(path.join(resourcesPath, 'backend'));
  }
  return roots;
}

function readPathValue(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): string {
  if (env.PATH !== undefined) return env.PATH;
  if (env.Path !== undefined) return env.Path;
  if (platform === 'win32') {
    for (const [key, value] of Object.entries(env)) {
      if (key.toLowerCase() === 'path' && value !== undefined) return value;
    }
  }
  return '';
}

function hasPathEntry(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if ('PATH' in env || 'Path' in env) return true;
  if (platform === 'win32') {
    return Object.keys(env).some((key) => key.toLowerCase() === 'path');
  }
  return false;
}

/**
 * Merges environment overlays onto a base env while reconciling Windows
 * case-variant `PATH`/`Path` keys so a later overlay always overrides an
 * earlier PATH regardless of key casing.
 */
export function mergeEnvWithPath(
  base: NodeJS.ProcessEnv,
  ...overlays: Array<NodeJS.ProcessEnv | undefined>
): NodeJS.ProcessEnv {
  const merged: NodeJS.ProcessEnv = { ...base };
  for (const overlay of overlays) {
    if (!overlay) continue;
    const overlayHasPath = Object.keys(overlay).some((key) => key.toLowerCase() === 'path');
    if (overlayHasPath) {
      for (const key of Object.keys(merged)) {
        if (key.toLowerCase() === 'path') delete merged[key];
      }
    }
    Object.assign(merged, overlay);
  }
  return merged;
}

export function withCleanPathEnv(
  rawEnv: NodeJS.ProcessEnv,
  cleanPath: string,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv {
  const next: NodeJS.ProcessEnv = { ...rawEnv };
  if (platform === 'win32') {
    for (const key of Object.keys(next)) {
      if (key.toLowerCase() === 'path') delete next[key];
    }
    next.Path = cleanPath;
  }
  next.PATH = cleanPath;
  return next;
}

function isOwnAppNodeModulesBin(
  directory: string,
  platform: NodeJS.Platform,
  appRoots: readonly string[],
): boolean {
  const p = platform === 'win32' ? win32 : posix;
  const normalized = p.normalize(directory).replace(/[\\/]+$/, '');
  if (!/(^|[\\/])node_modules[\\/]\.bin$/i.test(normalized)) {
    return false;
  }

  const resolvedDir = p.resolve(normalized);
  const candidateDirs = [resolvedDir];
  if (platform === process.platform) {
    try {
      candidateDirs.push(fsSync.realpathSync(resolvedDir));
    } catch {
      // Directory may not exist or be virtual
    }
  }

  for (const rawRoot of appRoots) {
    if (!rawRoot) continue;
    const resolvedRoot = p.resolve(rawRoot);
    const candidateRoots = [resolvedRoot];
    if (platform === process.platform) {
      try {
        candidateRoots.push(fsSync.realpathSync(resolvedRoot));
      } catch {
        // Root may not exist or be virtual
      }
    }

    for (const dir of candidateDirs) {
      for (const root of candidateRoots) {
        const rel = platform === 'win32'
          ? win32.relative(root.toLowerCase(), dir.toLowerCase())
          : posix.relative(root, dir);
        if (rel !== '' && rel !== '..' && !rel.startsWith('..' + p.sep) && !p.isAbsolute(rel)) {
          return true;
        }
      }
    }
  }

  return false;
}

/**
 * Returns a PATH string for resolving user-installed agent CLIs.
 * Strips only the app's own backend/install `node_modules/.bin` directories
 * (so pruned shims like `@openai/codex`'s `.bin/codex` under the app root are
 * never selected) while preserving developers' project-local `node_modules/.bin`.
 */
export function getInstalledCliPath(
  env: NodeJS.ProcessEnv = process.env,
  home?: string,
  platform: NodeJS.Platform = process.platform,
  augmentPath = true,
  appRoots: readonly string[] = getOwnAppRoots(),
): string {
  const p = platform === 'win32' ? win32 : posix;
  const rawPath = augmentPath
    ? getAugmentedPath({ ...env, PATH: readPathValue(env, platform) }, platform, home)
    : readPathValue(env, platform);
  return rawPath
    .split(p.delimiter)
    .map((directory) => directory.replace(/^"|"$/g, '').trim())
    .filter(Boolean)
    .map((directory) => p.resolve(directory))
    .filter((directory) => !isOwnAppNodeModulesBin(directory, platform, appRoots))
    .join(p.delimiter);
}

function isExistingFile(filePath: string, fsOps: CliLookupFs): boolean {
  try {
    return fsOps.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function isRunnableFile(
  filePath: string,
  agent: InstalledAgent,
  platform: NodeJS.Platform,
  fsOps: CliLookupFs,
): boolean {
  try {
    if (!fsOps.statSync(filePath).isFile()) return false;
    if (platform !== 'win32') {
      // JS entrypoints (e.g. CLAUDE_CODE_EXECUTABLE=/path/to/cli.js) run via Node and do not need +x.
      if (!(agent === 'claude' && /\.(?:js|mjs|cjs)$/i.test(filePath))) {
        fsOps.accessSync?.(filePath, fsSync.constants.X_OK);
      }
    }
    return true;
  } catch {
    return false;
  }
}

function parseWindowsCmdShimTarget(shimPath: string, fsOps: CliLookupFs): string | null {
  let content: string;
  try {
    content = fsOps.readFileSync(shimPath, 'utf8');
  } catch {
    return null;
  }

  // npm ends with the forwarding command. pnpm can wrap it in an IF/ELSE block.
  const target = content.match(/"(?:%dp0%|%~dp0)[\\/]*([^"\r\n]+\.(?:exe|[cm]?js))"[ \t]+%\*[ \t]*(?:\r?\n[ \t]*\))?\s*$/i);
  if (!target) return null;
  const entry = win32.resolve(win32.dirname(shimPath), target[1]!);
  return isExistingFile(entry, fsOps) ? entry : null;
}

function findCodexNativeWindowsBinary(
  scriptPath: string,
  arch: string,
  fsOps: CliLookupFs,
): string | null {
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const platformPackage = `codex-win32-${arch}`;
  let realScriptPath = scriptPath;
  try {
    // pnpm can link the visible package to a store where its native dependency lives.
    realScriptPath = fsOps.realpathSync?.(scriptPath) ?? scriptPath;
  } catch {
    // Continue with the path from the shim if the link cannot be resolved.
  }
  const packageRoot = win32.dirname(win32.dirname(realScriptPath));

  // Mirror the npm wrapper's dependency resolution for nested and hoisted installs.
  let directory = packageRoot;
  const roots: string[] = [];
  for (;;) {
    roots.push(win32.join(directory, 'node_modules', '@openai', platformPackage));
    const parent = win32.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  for (const root of [...roots, packageRoot]) {
    for (const bin of ['bin', 'codex']) {
      const file = win32.join(root, 'vendor', triple, bin, 'codex.exe');
      if (isExistingFile(file, fsOps)) return file;
    }
  }
  return null;
}

function resolveNodeCommand(
  cliEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  fsOps: CliLookupFs,
  shimDir?: string,
): string {
  if (platform === 'win32' && shimDir) {
    const besideShim = win32.join(shimDir, 'node.exe');
    if (isExistingFile(besideShim, fsOps)) return besideShim;
  }
  const onPath = findExecutable(platform === 'win32' ? 'node.exe' : 'node', cliEnv, platform, fsOps);
  if (onPath) return onPath;
  if (
    platform === process.platform
    && process.execPath
    && !process.versions.electron
  ) {
    return process.execPath;
  }
  return 'node';
}

function resolveAgentLaunch(
  agent: InstalledAgent | undefined,
  foundPath: string,
  cliEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
  fsOps: CliLookupFs,
): { executable: string; launch: AgentLaunch } | null {
  const batch = platform === 'win32' && /\.(cmd|bat)$/i.test(foundPath);
  const target = batch ? parseWindowsCmdShimTarget(foundPath, fsOps) : null;
  let executable = target ?? foundPath;

  if (agent === 'codex' && platform === 'win32' && /[\\/]codex[\\/]bin[\\/]codex\.js$/i.test(executable)) {
    // The Codex SDK takes only an executable path and spawns it directly.
    const nativeExe = findCodexNativeWindowsBinary(executable, arch, fsOps);
    if (!nativeExe) return null;
    executable = nativeExe;
  }
  if (/\.(?:js|mjs|cjs)$/i.test(executable)) {
    const shimDir = batch ? win32.dirname(foundPath) : undefined;
    const command = resolveNodeCommand(cliEnv, platform, fsOps, shimDir);
    return { executable, launch: { command, args: [executable], shell: false } };
  }
  return { executable, launch: { command: executable, args: [], shell: batch && !target } };
}

function findAgentExecutableAndLaunch(
  agent: InstalledAgent,
  cliEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  arch: string,
  explicitExecutable: string | undefined,
  fsOps: CliLookupFs,
): { executable: string; launch: AgentLaunch } | null {
  const p = platform === 'win32' ? win32 : posix;
  const envExplicit = agent === 'claude' ? cliEnv.CLAUDE_CODE_EXECUTABLE : cliEnv.CODEX_PATH;
  const explicitCandidate =
    (typeof explicitExecutable === 'string' && explicitExecutable.trim()) || envExplicit?.trim();

  let found: string | null;
  if (explicitCandidate) {
    const looksLikePath =
      explicitCandidate.includes('/')
      || explicitCandidate.includes('\\')
      || Boolean(p.parse(explicitCandidate).root);
    if (looksLikePath) {
      const absolute = p.resolve(explicitCandidate);
      found = isRunnableFile(absolute, agent, platform, fsOps) ? absolute : null;
    } else {
      found = findExecutable(explicitCandidate, cliEnv, platform, fsOps);
    }
  } else {
    found = findExecutable(HARNESSES[agent].binary, cliEnv, platform, fsOps);
  }

  if (!found) return null;
  return resolveAgentLaunch(agent, found, cliEnv, platform, arch, fsOps);
}

/** Resolve a CLI that speaks ACP directly using the same ordered PATH and shim handling. */
export function resolveDirectExecutable(binary: string, options: ResolveInstalledAgentOptions = {}):
  { launch: AgentLaunch; path: string } | null {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const fs = options.fs ?? defaultCliLookupFs;
  const path = getInstalledCliPath(env, options.home, platform, options.augmentPath !== false, options.appRoots);
  const cliEnv = withCleanPathEnv(env, path, platform);
  const found = findExecutable(binary, cliEnv, platform, fs);
  const resolved = found && resolveAgentLaunch(undefined, found, cliEnv, platform, options.arch ?? process.arch, fs);
  return resolved ? { launch: resolved.launch, path } : null;
}

function missingCliStatus(agent: InstalledAgent): CliStatus {
  if (agent === 'claude') {
    return {
      usable: false,
      message: 'Claude Code was not found on PATH. Install Claude Code, then try again.',
      setupIssue: 'missing-cli',
      recoveryCommand: 'npm install -g @anthropic-ai/claude-code',
      recoveryLabel: 'Copy install command',
    };
  }
  return {
    usable: false,
    message: 'Codex was not found on PATH. Install Codex, then try again.',
    setupIssue: 'missing-cli',
    recoveryCommand: 'npm install -g @openai/codex',
    recoveryLabel: 'Copy install command',
  };
}

/**
 * Single shared synchronous lookup-and-launch helper for installed Claude Code / Codex executables.
 * Reused by ACP conversations, SDK harness adapters, CLI adapters, terminal launches,
 * MCP Connect, and auth status probes.
 */
export function resolveInstalledAgent(
  agent: InstalledAgent,
  options: ResolveInstalledAgentOptions = {},
): ResolvedInstalledAgent {
  const rawEnv = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const arch = options.arch ?? process.arch;
  const fsOps = options.fs ?? defaultCliLookupFs;
  const appRoots = options.appRoots ?? getOwnAppRoots();
  let cleanPath = getInstalledCliPath(rawEnv, options.home, platform, options.augmentPath !== false, appRoots);
  const cliEnv = withCleanPathEnv(rawEnv, cleanPath, platform);

  const located = findAgentExecutableAndLaunch(
    agent,
    cliEnv,
    platform,
    arch,
    options.explicitExecutable,
    fsOps,
  );

  if (!located) {
    return {
      executable: null,
      launch: null,
      path: cleanPath,
      status: missingCliStatus(agent),
    };
  }

  const p = platform === 'win32' ? win32 : posix;
  if (options.sdk) {
    // Codex accepts an executable only. On POSIX, an executable script can
    // select its own interpreter via its shebang.
    if (agent === 'codex' && platform !== 'win32' && located.launch.args.length > 0) {
      located.launch = { command: located.executable, args: [], shell: false };
    }
    const { command, args, shell } = located.launch;
    const name = agent === 'claude' ? 'Claude Code' : 'Codex';
    let problem: string | undefined;
    if (shell) {
      problem = `${name} uses a Windows batch file that the SDK cannot launch. Reinstall ${name} or point to its executable, then try again.`;
    } else if (!p.isAbsolute(command)) {
      problem = `${name} needs Node.js for this installation. Install Node.js, then try again.`;
    } else if (platform === 'win32' && (!/\.(exe|com)$/i.test(command) || (agent === 'codex' && args.length > 0))) {
      problem = `The ${name} SDK needs a directly runnable executable. Reinstall ${name} or point to its executable, then try again.`;
    }
    if (problem) {
      return { executable: null, launch: null, path: cleanPath, status: { usable: false, message: problem, setupIssue: 'probe-failed' } };
    }
  }

  // ACP bridges that receive a JS entry use Node from PATH.
  if (located.launch.args.length > 0 && p.isAbsolute(located.launch.command)) {
    const nodeDir = p.dirname(located.launch.command);
    // Keep the shim's selected Node ahead of other Node installs on PATH.
    const entries = cleanPath.split(p.delimiter).filter(Boolean);
    cleanPath = [nodeDir, ...entries.filter((entry) => entry !== nodeDir)].join(p.delimiter);
  }

  return { executable: located.executable, launch: located.launch, path: cleanPath, status: { usable: true } };
}

/**
 * Resolves an installed Claude Code / Codex executable and optionally runs its
 * async, coalesced sign-in status probe when `requireUsable` is true.
 */
export async function resolveInstalledAgentAsync(
  agent: InstalledAgent,
  options: ResolveInstalledAgentAsyncOptions = {},
): Promise<ResolvedInstalledAgent> {
  const resolved = resolveInstalledAgent(agent, options);
  if (!options.requireUsable || !resolved.executable || !resolved.launch || !resolved.status.usable) {
    return resolved;
  }
  const rawEnv = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const cliEnv = withCleanPathEnv(rawEnv, resolved.path, platform);
  const detect = agent === 'claude' ? detectClaudeCliStatus : detectCodexCliStatus;
  const status = await detect({
    env: cliEnv,
    hasBinary: true,
    launch: resolved.launch,
    fs: options.fs,
    probeFn: options.probeFn,
    timeoutMs: options.timeoutMs,
    refresh: options.refresh,
  });
  return { ...resolved, status };
}

/**
 * Translates raw SDK/ACP/CLI startup errors for Claude or Codex into plain user
 * guidance for missing, too-old, or signed-out installations. Returns null when
 * the error is unrelated so callers can preserve the original message.
 */
export function classifyInstalledAgentError(agent: InstalledAgent, error: unknown):
  { issue: 'outdated' | 'missing-cli' | 'signed-out'; message: string } | undefined {
  const message = error instanceof Error ? error.message : String(error);
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code?: unknown }).code ?? '')
    : '';
  const isMissingCwd = /working directory does not exist/i.test(message);

  if (agent === 'claude') {
    if (
      /is too old|unknown option '--initialize-fields|minimum .*version|requires .*claude code \d/i.test(message)
    ) {
      return { issue: 'outdated', message: 'Your installed Claude Code is too old. Update Claude Code, then try again.' };
    }
    if (
      !isMissingCwd && (
        code === 'ENOENT'
        || /\bENOENT\b|Native CLI binary for .* not found|Claude(?: Code)? (?:native binary|executable|cli) (?:was )?not found|claude(?: code)?(?: cli)? (?:was )?not found|'claude' is not recognized/i.test(message)
      )
    ) {
      return { issue: 'missing-cli', message: 'Claude Code was not found on PATH. Install Claude Code, then try again.' };
    }
    if (/auth(?:entication)?[_ -]?required|not authenticated|not logged in|unauthorized/i.test(message)) {
      return { issue: 'signed-out', message: 'Claude Code is not signed in. Sign in with `claude /login`, then try again.' };
    }
    return undefined;
  }

  if (
    /is too old|unrecognized subcommand|unknown (?:option|flag)|unexpected argument|update codex|minimum .*version/i.test(message)
  ) {
    return { issue: 'outdated', message: 'Your installed Codex is too old. Update Codex, then try again.' };
  }
  if (
    !isMissingCwd && (
      code === 'ENOENT'
      || /\bENOENT\b|Unable to locate Codex CLI binaries|codex(?: cli)? (?:was )?not found|'codex' is not recognized/i.test(message)
    )
  ) {
    return { issue: 'missing-cli', message: 'Codex was not found on PATH. Install Codex, then try again.' };
  }
  if (/auth(?:entication)?[_ -]?required|not authenticated|not logged in|unauthorized/i.test(message)) {
    return { issue: 'signed-out', message: 'Codex is not signed in. Sign in with `codex login`, then try again.' };
  }
  return undefined;
}

export function formatInstalledAgentError(agent: InstalledAgent, error: unknown): string | null {
  return classifyInstalledAgentError(agent, error)?.message ?? null;
}

export function hasExplicitPathEnv(env: NodeJS.ProcessEnv | undefined, platform: NodeJS.Platform = process.platform): boolean {
  return env !== undefined && hasPathEntry(env, platform);
}

function resolveProbe(agent: InstalledAgent, options: DetectOptions) {
  const resolved = options.hasBinary === undefined
    ? resolveInstalledAgent(agent, { ...options, augmentPath: options.env === undefined })
    : undefined;
  const launch = options.launch ?? resolved?.launch;
  const rawEnv = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  return {
    hasBinary: options.hasBinary ?? Boolean(launch),
    launch: launch ?? { command: agent, args: [], shell: false },
    env: resolved ? withCleanPathEnv(rawEnv, resolved.path, platform) : rawEnv,
    status: resolved?.status,
  };
}

const statusCache = new Map<string, { status: CliStatus; expiresAt: number }>();
const inFlightProbes = new Map<string, Promise<CliStatus>>();
let cacheGeneration = 0;

/** Clears cached CLI availability statuses and in-flight probe tracking. */
export function clearCliStatusCache(): void {
  cacheGeneration += 1;
  statusCache.clear();
  inFlightProbes.clear();
}

function statSignature(filePath: string): string {
  try {
    const stat = fsSync.statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch {
    return 'missing';
  }
}

function buildProbeCacheKey(
  agent: 'claude' | 'codex' | 'copilot',
  launch: AgentLaunch,
  env: NodeJS.ProcessEnv,
  useRealFs: boolean,
): string {
  const fileSigs = useRealFs
    ? [statSignature(launch.command), ...(launch.args.length > 0 ? [statSignature(launch.args[0]!)] : [])]
    : [];
  return JSON.stringify([
    agent,
    launch.command,
    launch.args,
    Boolean(launch.shell),
    ...PROBE_ENV_KEYS.map((key) => env[key] ?? ''),
    ...fileSigs,
  ]);
}

function runCachedStatusProbe(
  key: string,
  options: { refresh?: boolean },
  execute: () => Promise<CliStatus>,
): Promise<CliStatus> {
  const inFlight = inFlightProbes.get(key);
  if (inFlight) return inFlight;

  if (!options.refresh) {
    const cached = statusCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return Promise.resolve(cached.status);
    }
  }

  const generation = cacheGeneration;
  const pending = execute().then((status) => {
    if (generation === cacheGeneration) {
      const ttl = status.usable ? CLI_PROBE_POSITIVE_TTL_MS : CLI_PROBE_NEGATIVE_TTL_MS;
      statusCache.delete(key);
      statusCache.set(key, { status, expiresAt: Date.now() + ttl });
      while (statusCache.size > STATUS_CACHE_MAX_ENTRIES) {
        const oldest = statusCache.keys().next().value;
        if (oldest === undefined) break;
        statusCache.delete(oldest);
      }
    }
    return status;
  }).finally(() => {
    if (inFlightProbes.get(key) === pending) {
      inFlightProbes.delete(key);
    }
  });

  inFlightProbes.set(key, pending);
  return pending;
}

function runLoginProbe(
  launch: AgentLaunch,
  args: string[],
  env: NodeJS.ProcessEnv,
  options: DetectOptions,
): Promise<Pick<ProcessProbeResult, 'exitCode' | 'stdout' | 'stderr' | 'error'>> {
  const run = options.probeFn ?? runProcessProbe;
  return run(launch.command, [...launch.args, ...args], {
    env,
    timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    shell: launch.shell,
  });
}

export function hasClaudeAuthEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(
    env.ANTHROPIC_API_KEY
    || env.ANTHROPIC_AUTH_TOKEN
    || env.CLAUDE_CODE_OAUTH_TOKEN
    || env.CLAUDE_CODE_USE_BEDROCK === '1'
    || env.AWS_ACCESS_KEY_ID
    || env.CLAUDE_CODE_USE_VERTEX === '1'
    || env.GOOGLE_APPLICATION_CREDENTIALS
    || env.CLAUDE_CODE_USE_FOUNDRY === '1'
  );
}

function classifyClaudeAuthStatus(
  authStatus: { exitCode: number | null; stdout?: string; error?: string },
): CliStatus {
  if (!authStatus.error && typeof authStatus.stdout === 'string') {
    try {
      const parsed = JSON.parse(authStatus.stdout) as { loggedIn?: unknown };
      if (parsed.loggedIn === true) return { usable: true };
      if (parsed.loggedIn === false) {
        return {
          usable: false,
          message: 'Claude Code is installed but not signed in. Sign in with `claude /login` (use your Claude subscription; no API key is required).',
          setupIssue: 'signed-out',
          recoveryCommand: 'claude auth login',
          recoveryLabel: 'Copy sign-in command',
        };
      }
    } catch {
      // A changed or malformed provider response is a compatibility failure,
      // not evidence that the user is signed out.
    }
  }

  return {
    usable: false,
    message: 'ContextSpace could not verify Claude Code login. Check it in a terminal, then recheck.',
    setupIssue: 'probe-failed',
    recoveryCommand: 'claude auth status --json',
    recoveryLabel: 'Copy status command',
  };
}

/**
 * Whether `claude` can be driven in print mode.
 *
 * `claude auth status --json` is the provider-owned authority. NexusFlow only
 * inspects the boolean `loggedIn` field and never reads or returns credential,
 * account, auth-method, or provider values.
 */
export async function detectClaudeCliStatus(options: ClaudeDetectOptions = {}): Promise<CliStatus> {
  const { hasBinary, launch, env, status } = resolveProbe('claude', options);
  if (status && !status.usable) return status;
  if (!hasBinary) return missingCliStatus('claude');

  if (hasClaudeAuthEnv(env)) return { usable: true };

  if (options.authStatus) {
    return classifyClaudeAuthStatus(options.authStatus);
  }

  const key = buildProbeCacheKey('claude', launch, env, !options.fs);
  return runCachedStatusProbe(key, options, async () => {
    const result = await runLoginProbe(launch, ['auth', 'status', '--json'], env, options);
    return classifyClaudeAuthStatus({
      exitCode: result.exitCode,
      stdout: result.stdout ?? '',
      error: result.error,
    });
  });
}

/** Whether the Antigravity CLI is present. It manages its own auth. */
export function detectAntigravityCliStatus(options: DetectOptions = {}): CliStatus {
  const env = options.env ?? { ...process.env, PATH: getAugmentedPath(process.env) };
  const hasBinary = options.hasBinary ?? findExecutable('agy', env) !== null;

  return hasBinary
    ? { usable: true }
    : {
      usable: false,
      message: 'Antigravity was not found on PATH. Install its command-line tool, then try again.',
      setupIssue: 'missing-cli',
      // From https://antigravity.google/docs/cli. The Windows command is for PowerShell.
      recoveryCommand: (options.platform ?? process.platform) === 'win32'
        ? 'irm https://antigravity.google/cli/install.ps1 | iex'
        : 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      recoveryLabel: 'Copy install command',
    };
}

export function hasCodexAuthEnv(env: NodeJS.ProcessEnv): boolean {
  return Boolean(env.OPENAI_API_KEY || env.CODEX_API_KEY);
}

function classifyCodexLoginStatus(
  loginStatus: { exitCode: number | null; error?: string },
): CliStatus {
  if (!loginStatus.error && loginStatus.exitCode === 0) return { usable: true };

  if (!loginStatus.error && loginStatus.exitCode === 1) {
    return {
      usable: false,
      message: 'Codex is installed but not signed in. Sign in with `codex login` (use your ChatGPT account; no API key is required).',
      setupIssue: 'signed-out',
      recoveryCommand: 'codex login',
      recoveryLabel: 'Copy sign-in command',
    };
  }

  return {
    usable: false,
    message: 'ContextSpace could not verify Codex login. Check it in a terminal, then recheck.',
    setupIssue: 'probe-failed',
    recoveryCommand: 'codex login status',
    recoveryLabel: 'Copy status command',
  };
}

/**
 * Whether Codex can run non-interactively with the user's existing CLI login.
 * `codex login status` is the supported auth probe and does not expose or copy
 * the credential store. A ChatGPT subscription login is sufficient; no API key
 * is required.
 */
export async function detectCodexCliStatus(options: CodexDetectOptions = {}): Promise<CliStatus> {
  const { hasBinary, launch, env, status } = resolveProbe('codex', options);
  if (status && !status.usable) return status;
  if (!hasBinary) return missingCliStatus('codex');

  if (hasCodexAuthEnv(env)) return { usable: true };

  if (options.loginStatus) {
    return classifyCodexLoginStatus(options.loginStatus);
  }

  const key = buildProbeCacheKey('codex', launch, env, !options.fs);
  return runCachedStatusProbe(key, options, async () => {
    const result = await runLoginProbe(launch, ['login', 'status'], env, options);
    return classifyCodexLoginStatus({
      exitCode: result.exitCode,
      error: result.error,
    });
  });
}

function classifyCopilotHelpStatus(
  helpStatus: { exitCode: number | null; output?: string; error?: string },
): CliStatus {
  if (helpStatus.exitCode === 0 && /--acp\b/.test(helpStatus.output ?? '')) {
    return { usable: true };
  }

  return {
    usable: false,
    message: helpStatus.error
      ? `ContextSpace could not inspect GitHub Copilot CLI ACP support (${helpStatus.error}). Update Copilot CLI and try again.`
      : 'The installed GitHub Copilot CLI does not expose ACP. Update it, then run `copilot login`.',
    setupIssue: 'probe-failed',
    recoveryCommand: helpStatus.error ? 'copilot help' : 'copilot login',
    recoveryLabel: helpStatus.error ? 'Copy status command' : 'Copy sign-in command',
  };
}

/**
 * Whether the installed Copilot CLI exposes its supported ACP server.
 *
 * Copilot has no documented non-interactive login-status command. Session
 * creation is therefore the authentication authority; this probe only avoids
 * advertising older installations that cannot speak ACP at all.
 */
export async function detectCopilotCliStatus(options: CopilotDetectOptions = {}): Promise<CliStatus> {
  const env = options.env ?? { ...process.env, PATH: getAugmentedPath(process.env) };
  const executable = options.hasBinary === false ? null : findExecutable('copilot', env);
  const hasBinary = options.hasBinary ?? executable !== null;

  if (!hasBinary) {
    return {
      usable: false,
      message: 'The GitHub Copilot CLI was not found on PATH. Install it, then run `copilot login`.',
      setupIssue: 'missing-cli',
      recoveryCommand: 'copilot login',
      recoveryLabel: 'Copy sign-in command',
    };
  }

  // A classic PAT takes precedence over saved OAuth but is unsupported by the
  // Copilot CLI, so this is one credential failure we can identify safely.
  const token = env.COPILOT_GITHUB_TOKEN ?? env.GH_TOKEN ?? env.GITHUB_TOKEN;
  if (token?.startsWith('ghp_')) {
    return {
      usable: false,
      message: 'GitHub Copilot CLI does not support classic `ghp_` tokens. Remove the overriding token and run `copilot login`.',
      setupIssue: 'signed-out',
      recoveryCommand: 'copilot login',
      recoveryLabel: 'Copy sign-in command',
    };
  }

  if (options.helpStatus) {
    return classifyCopilotHelpStatus(options.helpStatus);
  }

  const launch: AgentLaunch = options.launch ?? {
    command: executable ?? 'copilot',
    args: [],
    shell: (options.platform ?? process.platform) === 'win32' && /\.(cmd|bat)$/i.test(executable ?? ''),
  };
  const key = buildProbeCacheKey('copilot', launch, env, !options.fs);
  return runCachedStatusProbe(key, options, async () => {
    const run = options.probeFn ?? runProcessProbe;
    const result = await run(launch.command, [...launch.args, 'help'], {
      env,
      timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
      shell: launch.shell,
    });
    return classifyCopilotHelpStatus({
      exitCode: result.exitCode,
      output: `${result.stdout ?? ''}\n${result.stderr ?? ''}`,
      error: result.error,
    });
  });
}
