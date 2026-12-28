#!/usr/bin/env node
/**
 * Start-up check: what a command loads before it answers, how much code the app's window loads before it shows anything,
 * and how many ContextSpace tool servers one Claude chat starts.
 *
 * It counts work, not time, so the answer does not depend on how busy the computer is. Everything runs in a throwaway
 * home folder. The chat part runs the real bridge and the Claude Code copy `npm ci` installs, opens a session and
 * sends no message, so it needs no account and no network.
 *
 *   node perf/startup.mjs          (needs `npm run build` first)
 *
 * A limit is a ceiling to lower when a change makes a start lighter. Raising one needs a reason in the same change.
 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fixtureEnv } from './lib/env.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIB = path.join(REPO_ROOT, 'perf', 'lib');
const CLI = path.join(REPO_ROOT, 'dist', 'index.js');
const DESKTOP_SERVER = path.join(REPO_ROOT, 'dist', 'desktop-server.js');
const GUI = path.join(REPO_ROOT, 'dist', 'gui');
const TIMEOUT_MS = 60_000;

/** The most modules each start may load, leaving out Node's own. */
const LIMITS = { version: 24, plan: 620, toolServer: 340, desktopServer: 860 };

/** The most the window may load at its start, in KB before compression. A part a person may never open loads when it is shown. */
const WINDOW_LIMITS_KB = { js: 1450, css: 290 };

const scratch = mkdtempSync(path.join(os.tmpdir(), 'cs-startup-'));
const home = path.join(scratch, 'home');
const workspace = path.join(scratch, 'workspaces', 'startup-check');
const env = (extra) => {
  const clean = fixtureEnv(home, {
    PM2_HOME: path.join(scratch, 'pm2'),
    NODE_COMPILE_CACHE: path.join(scratch, 'node-cache'),
    XDG_CACHE_HOME: path.join(home, '.cache'),
    ...extra,
  });
  // Run from inside an assistant, the check must not look like part of that assistant's own session.
  for (const name of Object.keys(clean)) if (/^(CLAUDECODE$|CLAUDE_|ANTHROPIC_|CTXSPACE_|CONTEXTSPACE_|NEXUSFLOW_)/.test(name) && !(name in extra)) delete clean[name];
  return clean;
};

function prepare() {
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace, { recursive: true });
  writeFileSync(path.join(workspace, 'contextspace.json'), JSON.stringify({
    id: 'startup-check', branchName: 'startup-check', description: 'Start-up check', repos: [], workspacePath: workspace,
    assistants: [], createdAt: '2026-01-01T00:00:00.000Z', mode: 'worktree',
  }, null, 2));
  writeFileSync(path.join(workspace, 'PLAN.md'), '# Start-up check\n\n## Checkpoints\n\n- [ ] A checkpoint\n  - [ ] A step\n');
}

/** Runs the CLI and returns the modules it loaded and what it printed. `talk` may write to its stdin and decides when it ends. */
async function modulesLoadedBy(args, talk) {
  const countFile = path.join(scratch, 'modules.json');
  rmSync(countFile, { force: true });
  const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(LIB, 'count-modules.mjs')).href, CLI, ...args], {
    cwd: workspace, env: env({ CS_MODULE_COUNT_FILE: countFile }), stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (data) => { stdout += data; talk?.(child, stdout); });
  child.stderr.on('data', (data) => { stderr += data; });
  if (talk) talk(child, '');
  else child.stdin.end();
  const code = await exitOf(child, args.join(' '));
  if (code !== 0) throw new Error(`ctxspace ${args.join(' ')} ended with code ${code}.\n${stderr || stdout}`);
  return { ...JSON.parse(readFileSync(countFile, 'utf8')), stdout, stderr };
}

function exitOf(child, what) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${what} did not end within ${TIMEOUT_MS / 1000} s.`)); }, TIMEOUT_MS);
    child.once('error', (error) => { clearTimeout(timer); reject(error); });
    child.once('close', (code) => { clearTimeout(timer); resolve(code); });
  });
}

/** Asks the tool server for its tools, as an assistant does when a chat opens, then hangs up. */
function askForTools() {
  let step = 0;
  const send = (child, message) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  return (child, stdout) => {
    if (step === 0) {
      step = 1;
      send(child, { id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'startup-check', version: '1.0.0' } } });
    } else if (step === 1 && stdout.includes('"id":1')) {
      step = 2;
      send(child, { method: 'notifications/initialized' });
      send(child, { id: 2, method: 'tools/list' });
    } else if (step === 2 && /"id":2.*\n/.test(stdout)) {
      step = 3;
      child.stdin.end();
    }
  };
}

function expectTools({ stdout, stderr }) {
  const responses = stdout.trim().split('\n').map((line) => JSON.parse(line));
  const tools = responses.find((message) => message.id === 2)?.result?.tools;
  if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error(`The tool server did not list its tools:\n${stdout}${stderr}`);
  }
}

/**
 * Opens one Claude chat as the app does, for a person who has registered ContextSpace under every name it has used and
 * has a server of their own. Returns the servers that started.
 */
async function serversOneClaudeChatStarts() {
  const load = (file) => import(pathToFileURL(path.join(REPO_ROOT, 'dist', file)).href);
  const [{ CHAT_HARNESSES }, { getAcpMcpServer, REGISTERED_SERVER_NAMES }] = await Promise.all([
    load('agent/acp/catalogue.js'), load('agent/acp-mcp-config.js'),
  ]);
  const mark = path.join(scratch, 'started');
  const claudeHome = path.join(scratch, 'claude');
  mkdirSync(claudeHome, { recursive: true });
  writeFileSync(mark, '');
  const marker = (name) => ({ command: process.execPath, args: [path.join(LIB, 'marker-server.mjs'), name] });
  const ownServer = 'the-persons-own';
  const { name: sessionServer } = getAcpMcpServer(workspace, 'developer');
  writeFileSync(path.join(claudeHome, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true,
    mcpServers: Object.fromEntries([...REGISTERED_SERVER_NAMES, ownServer].map((name) => [name, { type: 'stdio', ...marker(name), env: { MARK: mark } }])),
  }));

  const bridge = spawn(process.execPath, [path.join(REPO_ROOT, 'node_modules', '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js')], {
    cwd: workspace,
    // A key that is not one, and an address nothing listens on: the session opens, and nothing can be sent.
    env: env({
      CLAUDE_CONFIG_DIR: claudeHome,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      ANTHROPIC_API_KEY: 'startup-check-not-a-key',
      ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
    }),
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  let stderr = '';
  bridge.stdin.on('error', (error) => { stderr = (stderr + error.message).slice(-2000); });
  bridge.stderr.on('data', (data) => { stderr = (stderr + data).slice(-2000); });
  const answers = new Map();
  let buffered = '';
  bridge.stdout.on('data', (data) => {
    buffered += data;
    const lines = buffered.split('\n');
    buffered = lines.pop();
    for (const line of lines) {
      try { const message = JSON.parse(line); answers.get(message.id)?.(message); } catch { /* not a message */ }
    }
  });
  let id = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    id += 1;
    const timer = setTimeout(() => reject(new Error(`The chat did not answer ${method} within ${TIMEOUT_MS / 1000} s.\n${stderr}`)), TIMEOUT_MS);
    answers.set(id, (message) => {
      clearTimeout(timer);
      if (message.error) reject(new Error(`The chat refused ${method}: ${JSON.stringify(message.error)}\n${stderr}`));
      else resolve(message.result);
    });
    bridge.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`, (error) => {
      if (error) {
        clearTimeout(timer);
        reject(new Error(`Could not send ${method} to the Claude bridge: ${error.message}\n${stderr}`));
      }
    });
  });
  const started = () => readFileSync(mark, 'utf8').split('\n').filter(Boolean);
  try {
    await call('initialize', { protocolVersion: 1, clientCapabilities: {} });
    await call('session/new', {
      cwd: workspace,
      mcpServers: [{ name: sessionServer, ...marker(sessionServer), env: [{ name: 'MARK', value: mark }] }],
      _meta: CHAT_HARNESSES.claude.mcp.sessionMeta(),
    });
    // The person's own server shows that Claude has read their registrations. After it, give the rest time to start.
    const deadline = Date.now() + TIMEOUT_MS;
    while (!(started().includes(ownServer) && started().includes(sessionServer))) {
      if (Date.now() > deadline) throw new Error(`Expected ${sessionServer} and ${ownServer} to start; saw: ${started().join(', ') || 'none'}.\n${stderr}`);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    return started().filter((name) => name !== ownServer).sort();
  } finally {
    await endWithChildren(bridge);
  }
}

/** Ends a program started in its own process group, and waits until everything it started has ended too. */
async function endWithChildren(child) {
  if (process.platform === 'win32') {
    if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
    const ended = new Promise((resolve) => child.once('exit', resolve));
    // Ending only the bridge would leave Claude and its servers running, and they hold the scratch folder open.
    const { status } = spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
    if (status !== 0) child.kill();
    await ended;
    return;
  }
  const signalGroup = (signal) => { try { process.kill(-child.pid, signal); return true; } catch { return false; } };
  signalGroup('SIGTERM');
  for (let waited = 0; waited < 10_000 && signalGroup(0); waited += 100) {
    if (waited === 5_000) signalGroup('SIGKILL');
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function reportModules(name, { total, byOwner }, limit) {
  const ok = total <= limit;
  const largest = Object.entries(byOwner).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([owner, count]) => `${owner} ${count}`).join(', ');
  console.log(`${ok ? '✓' : '✗'} ${name}: ${total} modules (limit ${limit}). Most: ${largest}`);
  return ok;
}

/** Starts the bundled desktop backend until it reports its ready port, then stops it cleanly and returns its module counts. */
async function modulesLoadedByDesktopServer() {
  const countFile = path.join(scratch, 'desktop-modules.json');
  rmSync(countFile, { force: true });
  const child = spawn(process.execPath, ['--import', pathToFileURL(path.join(LIB, 'count-modules.mjs')).href, DESKTOP_SERVER, '0'], {
    cwd: workspace,
    env: env({ CS_MODULE_COUNT_FILE: countFile }),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    detached: process.platform !== 'win32',
  });
  let stdout = '';
  let stderr = '';
  let ready = false;
  child.stdout.on('data', (data) => {
    stdout += data;
    if (!ready && /NEXUSFLOW_READY_PORT=\d+/.test(stdout)) {
      ready = true;
      child.send('flush-and-exit');
    }
  });
  child.stderr.on('data', (data) => { stderr += data; });
  try {
    const code = await exitOf(child, 'desktop-server');
    if (!ready || code !== 0) {
      throw new Error(`desktop-server ended with code ${code} (ready=${ready}).\n${stderr || stdout}`);
    }
    return { ...JSON.parse(readFileSync(countFile, 'utf8')), stdout, stderr };
  } finally {
    await endWithChildren(child);
  }
}

/** The files the built page asks for by itself: its scripts, what they import, and its styles. */
function filesTheWindowLoads() {
  const page = path.join(GUI, 'index.html');
  if (!existsSync(page)) throw new Error('dist/gui/index.html is missing. Run "npm run build" first.');
  const names = [...readFileSync(page, 'utf8').matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]);
  return [...new Set(names)].map((name) => ({ name: path.basename(name), kind: path.extname(name).slice(1), bytes: statSync(path.join(GUI, name)).size }));
}

function reportWindow(files, kind, limit) {
  const own = files.filter((file) => file.kind === kind).sort((a, b) => b.bytes - a.bytes);
  if (own.length === 0) throw new Error(`Found no .${kind} file in dist/gui/index.html, so this check no longer reads the page correctly.`);
  const kb = (bytes) => Math.round(bytes / 1000);
  const total = own.reduce((sum, file) => sum + file.bytes, 0);
  const ok = total <= limit * 1000;
  const largest = own.slice(0, 5).map((file) => `${file.name} ${kb(file.bytes)}`).join(', ');
  console.log(`${ok ? '✓' : '✗'} The app's window, .${kind}: ${kb(total)} KB in ${own.length} files (limit ${limit}). Largest: ${largest}`);
  return ok;
}

let passed = true;
try {
  if (!existsSync(CLI)) throw new Error('dist/index.js is missing. Run "npm run build:backend" first.');
  prepare();
  const version = await modulesLoadedBy(['--version']);
  const manifest = JSON.parse(readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  if (version.stdout.trim() !== manifest.version) {
    throw new Error(`ctxspace --version did not print ${manifest.version}:\n${version.stdout}${version.stderr}`);
  }
  passed = reportModules('ctxspace --version', version, LIMITS.version) && passed;

  const plan = await modulesLoadedBy(['plan']);
  if (!plan.stdout.includes('A checkpoint')) throw new Error(`ctxspace plan did not show the plan:\n${plan.stdout}${plan.stderr}`);
  passed = reportModules('ctxspace plan', plan, LIMITS.plan) && passed;

  const toolServer = await modulesLoadedBy(['mcp', 'run', workspace, '--role', 'developer'], askForTools());
  expectTools(toolServer);
  passed = reportModules('Tool server', toolServer, LIMITS.toolServer) && passed;

  const desktopServer = await modulesLoadedByDesktopServer();
  passed = reportModules('Desktop server', desktopServer, LIMITS.desktopServer) && passed;

  const windowFiles = filesTheWindowLoads();
  passed = reportWindow(windowFiles, 'js', WINDOW_LIMITS_KB.js) && passed;
  passed = reportWindow(windowFiles, 'css', WINDOW_LIMITS_KB.css) && passed;

  const servers = await serversOneClaudeChatStarts();
  const one = servers.length === 1;
  console.log(`${one ? '✓' : '✗'} One Claude chat starts ${servers.length} ContextSpace tool server${one ? '' : 's'}: ${servers.join(', ')}`);
  passed = one && passed;
} catch (error) {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  passed = false;
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
process.exit(passed ? 0 : 1);
