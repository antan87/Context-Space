// Stages the NexusFlow backend for packaging: builds the CLI, copies dist/ and
// the package manifests into desktop/backend/, installs production-only
// dependencies there, and prunes the bundled Claude/Codex platform binary
// packages (the app uses the user's installed Claude Code and Codex CLIs).
// electron-builder then ships desktop/backend as an extraResource, and main.js
// runs backend/dist/desktop-server.js via Electron-as-Node.
import { execSync } from 'node:child_process';
import { constants, closeSync, existsSync, fstatSync, openSync, rmSync, mkdirSync, cpSync, copyFileSync, chmodSync, statSync, lstatSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findBundledAgentPackages, pruneBundledAgentPackages } from './bundled-agent-packages.mjs';

export { findBundledAgentPackages, pruneBundledAgentPackages };

const desktopDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defaultRepoRoot = path.resolve(desktopDir, '..');
const stageMarker = '.contextspace-backend-stage';
const stageMarkerContents = 'ContextSpace backend stage\n';

const defaultRun = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'inherit', shell: true });

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

// Resolve existing ancestors as well, so an absent child of a symlink or
// junction is subject to the same checkout protection as an existing folder.
function resolveOutput(dir) {
  try {
    return realpathSync(dir);
  } catch (error) {
    if (error.code !== 'ENOENT' || path.dirname(dir) === dir) throw error;
    return path.join(resolveOutput(path.dirname(dir)), path.basename(dir));
  }
}

function isLegacyStage(repoRoot, backendDir) {
  const legacyFiles = ['package.json', 'dist/index.js', 'node_modules/hono/package.json', 'node_modules/node-pty/package.json'];
  if (!legacyFiles.every((file) => existsSync(path.join(backendDir, file)))) return false;
  const stagedManifest = readFileSync(path.join(backendDir, 'package.json'), 'utf8');
  const sourceManifest = readFileSync(path.join(repoRoot, 'package.json'), 'utf8');
  try {
    const name = JSON.parse(sourceManifest)?.name;
    return typeof name === 'string' && JSON.parse(stagedManifest)?.name === name;
  } catch {
    return false;
  }
}

function hasStageMarker(marker) {
  const noFollow = constants.O_NOFOLLOW ?? 0;
  let fd;
  try {
    // Nonblocking open lets fstat reject a FIFO without waiting for a writer.
    fd = openSync(marker, constants.O_RDONLY | noFollow | (constants.O_NONBLOCK ?? 0));
    const stat = fstatSync(fd);
    if (!stat.isFile()) return false;
    if (!noFollow) {
      // On platforms without O_NOFOLLOW, require the directory entry to name
      // the same regular file that was opened, then read the descriptor.
      const entry = lstatSync(marker);
      if (!entry.isFile() || entry.dev !== stat.dev || entry.ino !== stat.ino) return false;
    }
    return readFileSync(fd, 'utf8') === stageMarkerContents;
  } catch (error) {
    if (['ENOENT', 'ELOOP', 'EISDIR'].includes(error.code)) return false;
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function validateOutput(repoRoot, backendDir) {
  const reject = (reason) => { throw new Error(`Refusing --out-dir "${backendDir}": ${reason}`); };
  const source = realpathSync(repoRoot);
  const output = resolveOutput(backendDir);
  const dedicated = path.relative(repoRoot, backendDir) === path.join('desktop', 'backend')
    && path.relative(source, output) === path.join('desktop', 'backend');
  if (isWithin(backendDir, repoRoot) || isWithin(output, source)
    || (!dedicated && (isWithin(repoRoot, backendDir) || isWithin(source, output)))) {
    reject('choose a folder outside the repository');
  }

  let stat;
  try {
    stat = lstatSync(backendDir);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (!stat.isDirectory()) reject('choose a directory that is not a symbolic link');
  const entries = readdirSync(backendDir);
  if (entries.length === 0) return;
  const allowed = [stageMarker, 'dist', 'node_modules', 'package.json', 'package-lock.json'];
  if (entries.some((entry) => !allowed.includes(entry))) reject('choose an empty or previously staged folder');
  if (hasStageMarker(path.join(backendDir, stageMarker))) return;

  // Recognize completed stages created before the marker was added.
  if (isLegacyStage(repoRoot, backendDir)) return;
  reject('choose an empty or previously staged folder');
}

/**
 * @param {{ repoRoot?: string, backendDir?: string, skipBuild?: boolean, run?: (cmd: string, cwd: string) => void }} [options]
 */
export function prepareBackend(options = {}) {
  if (typeof options.backendDir === 'string' && options.backendDir.trim() === '') {
    throw new Error('--out-dir requires a non-empty path');
  }
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot);
  const backendDir = path.resolve(options.backendDir ?? path.join(repoRoot, 'desktop', 'backend'));
  const skipBuild = options.skipBuild === true;
  const run = options.run ?? defaultRun;

  validateOutput(repoRoot, backendDir);
  if (!skipBuild) {
    console.log('[prepare-backend] building the CLI…');
    run('npm run build', repoRoot);
  }

  if (!existsSync(path.join(repoRoot, 'dist', 'index.js'))) {
    throw new Error('Build did not produce dist/index.js');
  }

  validateOutput(repoRoot, backendDir);
  console.log(`[prepare-backend] staging backend into ${backendDir}…`);
  rmSync(backendDir, { recursive: true, force: true });
  mkdirSync(backendDir, { recursive: true });
  writeFileSync(path.join(backendDir, stageMarker), stageMarkerContents, { flag: 'wx' });
  cpSync(path.join(repoRoot, 'dist'), path.join(backendDir, 'dist'), { recursive: true });
  copyFileSync(path.join(repoRoot, 'package.json'), path.join(backendDir, 'package.json'));
  const lock = path.join(repoRoot, 'package-lock.json');
  if (existsSync(lock)) copyFileSync(lock, path.join(backendDir, 'package-lock.json'));

  console.log('[prepare-backend] installing production dependencies…');
  run(existsSync(path.join(backendDir, 'package-lock.json')) ? 'npm ci --omit=dev' : 'npm install --omit=dev', backendDir);

  // Leave out the bundled Claude Code and Codex platform binary packages for all
  // platforms while keeping their JS SDK packages and all other optional native
  // dependencies (such as node-pty).
  const nodeModulesDir = path.join(backendDir, 'node_modules');
  const pruned = pruneBundledAgentPackages(nodeModulesDir);
  if (pruned.length > 0) {
    console.log(`[prepare-backend] pruned bundled agent binaries: ${pruned.map((entry) => entry.relativePath).join(', ')}`);
  }
  const remainingBundled = findBundledAgentPackages(nodeModulesDir);
  if (remainingBundled.length > 0) {
    throw new Error(
      `[prepare-backend] bundled agent binaries remained after pruning: ${remainingBundled.map((entry) => entry.relativePath).join(', ')}`,
    );
  }

  // npm's node-pty@1.1.0 Darwin prebuilds contain spawn-helper with mode 0644.
  // Repair the staged copy before electron-builder snapshots it into Resources.
  if (process.platform === 'darwin') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
    for (const relative of [
      path.join('build', 'Release', 'spawn-helper'),
      path.join('build', 'Debug', 'spawn-helper'),
      path.join('prebuilds', `darwin-${arch}`, 'spawn-helper'),
    ]) {
      const helper = path.join(backendDir, 'node_modules', 'node-pty', relative);
      if (existsSync(helper) && statSync(helper).isFile()) chmodSync(helper, statSync(helper).mode | 0o111);
    }
  }

  // Guard: fail loudly if the production install didn't actually stage its deps.
  // A silently empty node_modules would package into an app whose backend can't
  // start (ERR_MODULE_NOT_FOUND at launch) — catch it here, at build time.
  // node-pty is optional for CLI installs; desktop distributions require it.
  if (!existsSync(path.join(backendDir, 'node_modules', 'node-pty', 'package.json'))) {
    throw new Error('Native terminal dependency is missing from the staged backend. Install the platform build prerequisites and retry.');
  }

  const sentinel = path.join(backendDir, 'node_modules', 'hono', 'package.json');
  if (!existsSync(sentinel)) {
    throw new Error(
      `[prepare-backend] runtime dependencies missing after install (expected ${sentinel}). ` +
        'The bundled backend would fail to start — aborting.',
    );
  }

  console.log('[prepare-backend] done.');
  return { backendDir, pruned };
}

export function parseCliArgs(argv) {
  let backendDir;
  let skipBuild = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const value = argv[++i];
      if (!value || value.startsWith('-')) throw new Error('--out-dir requires a path');
      backendDir = value;
    } else if (arg.startsWith('--out-dir=')) {
      const value = arg.slice('--out-dir='.length);
      if (!value) throw new Error('--out-dir requires a path');
      backendDir = value;
    } else if (arg === '--skip-build') {
      skipBuild = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { backendDir, skipBuild };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    prepareBackend(parseCliArgs(process.argv.slice(2)));
  } catch (error) {
    console.error(`[prepare-backend] ${error.message}`);
    process.exitCode = 1;
  }
}
