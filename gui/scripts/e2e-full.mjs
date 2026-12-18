#!/usr/bin/env node
// Full browser run, made faster. Builds the app once in development mode (React's checks stay on) and serves that
// build instead of the dev server, with as many workers as memory allows (at most 3 on an 8-core host).
// Three passes, each always runs:
//   1. everything else, on the build, in parallel;
//   2. tests tagged @dev-server (they import app source in the page), on the dev server, one at a time;
//   3. tests tagged @alone (they slow the CPU on purpose), on the build, one at a time.
// Usage: node scripts/e2e-full.mjs [playwright args]. E2E_WORKERS picks the worker count for pass 1.
// An --output=<dir> argument gets one sub-folder per pass, so a later pass does not wipe an earlier one's results.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (cmd, args, env = {}) => spawnSync(cmd, args, {
  cwd: gui, stdio: 'inherit', shell: process.platform === 'win32', env: { ...process.env, ...env },
});

function workers() {
  if (process.env.E2E_WORKERS) return process.env.E2E_WORKERS;
  let available = freemem();
  try {
    const line = spawnSync('free', ['-b'], { encoding: 'utf8' }).stdout.split('\n').find((l) => l.startsWith('Mem:'));
    if (line) available = Number(line.trim().split(/\s+/)[6]);
  } catch { /* freemem() is enough where free(1) is missing */ }
  const gb = available / 2 ** 30;
  return gb >= 6 ? '3' : gb >= 4 ? '2' : '1';
}

if (!existsSync(path.join(gui, '..', 'dist', 'server.js'))) {
  console.error('e2e-full: build the backend first (npm run build:backend): some specs start the real server.');
  process.exit(1);
}

const output = process.argv.slice(2).find((arg) => arg.startsWith('--output='))?.slice('--output='.length);
const passArgs = (name) => process.argv.slice(2)
  .filter((arg) => !arg.startsWith('--output='))
  .concat(output ? [`--output=${path.join(output, name)}`] : []);

const dist = mkdtempSync(path.join(process.env.E2E_SCRATCH ?? tmpdir(), 'e2e-dist-'));
const failed = [];
try {
  const build = run('npx', ['vite', 'build', '--mode', 'development', '--minify', 'false', '--outDir', dist, '--emptyOutDir'],
    { NODE_ENV: 'development' });
  const count = workers();
  const passes = build.status !== 0 ? (failed.push('build'), []) : [
    ['parallel', [`--workers=${count}`, '--grep-invert', '@alone|@dev-server'], { E2E_DIST: dist }],
    ['dev-server', ['--workers=1', '--grep', '@dev-server', '--grep-invert', '@alone'], {}],
    ['alone', ['--workers=1', '--grep', '@alone'], { E2E_DIST: dist }],
  ];
  for (const [name, args, env] of passes) {
    console.log(`\ne2e-full: pass "${name}" (${args.join(' ')})`);
    const result = run('npx', ['playwright', 'test', ...args, ...passArgs(name)], env);
    if (result.status !== 0) failed.push(name);
  }
} finally {
  rmSync(dist, { recursive: true, force: true });
}
console.log(failed.length ? `\ne2e-full: failed in ${failed.join(', ')}` : '\ne2e-full: all passes passed');
process.exitCode = failed.length ? 1 : 0;
