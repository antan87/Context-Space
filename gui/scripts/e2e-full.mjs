#!/usr/bin/env node
// Full browser run, made faster. Builds the app once, as it ships (production mode), and serves that build instead of
// the dev server, with as many workers as memory allows (at most 3 on an 8-core host). A production build runs the
// suite in about half the time of a development one (19 Dec: 22 min against 41); CI's sharded run on every PR keeps
// React's development checks. E2E_BUILD=development builds in development mode instead.
// Three passes, each always runs:
//   1. everything else, on the build, in parallel;
//   2. tests tagged @dev-server (they import app source in the page), on the dev server, one at a time;
//   3. tests tagged @alone (they slow the CPU on purpose), on the build, one at a time.
// Usage: node scripts/e2e-full.mjs [playwright args]. E2E_WORKERS picks the worker count for pass 1.
// Results go to <output>/<pass> (default test-results/<pass>) and HTML reports to playwright-report/<pass>.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { freemem, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const gui = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Node runs each tool's own CLI file, with no shell between: Windows' cmd.exe would read the | in a
// --grep-invert pattern as a pipe and split paths with spaces.
const cli = {
  vite: path.join(gui, 'node_modules', 'vite', 'bin', 'vite.js'),
  playwright: path.join(gui, 'node_modules', '@playwright', 'test', 'cli.js'),
};
const run = (tool, args, env = {}, options = {}) => {
  const merged = { ...process.env, ...env };
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete merged[key];
  return spawnSync(process.execPath, [cli[tool], ...args], { cwd: gui, stdio: 'inherit', env: merged, ...options });
};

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

// Every pass gets its own results and HTML report folder: Playwright clears its output folder at the start of a run.
const forwarded = [];
let output = 'test-results';
for (let index = 2; index < process.argv.length; index += 1) {
  const arg = process.argv[index];
  if (arg === '--output' || arg === '-o') output = process.argv[++index] ?? output;
  else if (arg.startsWith('--output=')) output = arg.slice('--output='.length);
  else forwarded.push(arg);
}
const reports = process.env.PLAYWRIGHT_HTML_OUTPUT_DIR ?? 'playwright-report';

// A filter may match no test in one pass (a file with no @alone tests), but must match some test in the run.
const listed = run('playwright', ['test', '--list', ...forwarded], {}, { stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8' });
const total = Number(/Total: (\d+) tests?/.exec(listed.stdout ?? '')?.[1] ?? 0);
if (listed.status !== 0 || total === 0) {
  console.error('e2e-full: no tests match these arguments.');
  process.exit(1);
}

const dist = mkdtempSync(path.join(process.env.E2E_SCRATCH ?? tmpdir(), 'e2e-dist-'));
const failed = [];
try {
  const production = process.env.E2E_BUILD !== 'development';
  const build = run('vite', production
    ? ['build', '--outDir', dist, '--emptyOutDir']
    : ['build', '--mode', 'development', '--minify', 'false', '--outDir', dist, '--emptyOutDir'],
  { NODE_ENV: production ? 'production' : 'development' });
  const count = workers();
  const passes = build.status !== 0 ? (failed.push('build'), []) : [
    ['parallel', [`--workers=${count}`, '--grep-invert', '@alone|@dev-server'], { E2E_DIST: dist }],
    // These import app source in the page, so they need the dev server even when the caller set E2E_DIST.
    ['dev-server', ['--workers=1', '--grep', '@dev-server', '--grep-invert', '@alone'], { E2E_DIST: undefined }],
    ['alone', ['--workers=1', '--grep', '@alone'], { E2E_DIST: dist }],
  ];
  for (const [name, args, env] of passes) {
    console.log(`\ne2e-full: pass "${name}" (${args.join(' ')})`);
    const result = run('playwright', ['test', ...args, '--pass-with-no-tests', ...forwarded, `--output=${path.join(output, name)}`], {
      ...env,
      // A failed pass must not open its report and wait: the next passes and the cleanup still have to run.
      PLAYWRIGHT_HTML_OPEN: 'never',
      PLAYWRIGHT_HTML_OUTPUT_DIR: path.join(reports, name),
    });
    if (result.status !== 0) failed.push(name);
  }
} finally {
  rmSync(dist, { recursive: true, force: true });
}
console.log(failed.length ? `\ne2e-full: failed in ${failed.join(', ')}` : '\ne2e-full: all passes passed');
process.exitCode = failed.length ? 1 : 0;
