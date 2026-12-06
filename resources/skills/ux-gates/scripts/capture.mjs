#!/usr/bin/env node
/**
 * Reusable Playwright before/after screenshot + visible-text capture helper for UX gates.
 *
 * Run from a directory where `playwright` can be resolved (for example your frontend folder):
 *   node <skill-dir>/scripts/capture.mjs <baseUrl> <outDir> <before|after> [--steps <steps.mjs>] [--allow-writes]
 *
 * Without `--steps`, captures `<baseUrl>/` at desktop light (1440x900), compact dark (1100x700),
 * and narrow mobile light (420x844).
 *
 * With `--steps <steps.mjs>`, loads a default-exported async function:
 *   export default async function ({ baseUrl, openPage, shot, outDir, tag }) {
 *     const { ctx, page } = await openPage(1440, 900, 'light');
 *     await page.goto(baseUrl + '/');
 *     await shot(page, '01-home-1440');
 *     await ctx.close();
 *   }
 *
 * Safety notes:
 * - In default read-only mode, context-wide routing blocks non-GET/HEAD/OPTIONS HTTP requests
 *   (including in popups) and disables service workers. Apps that mutate state over WebSockets
 *   or GET endpoints should still be served against disposable fixtures.
 * - Captures reject symlinked output paths/ancestors and write PNG + .txt pairs exclusively
 *   with rollback on failure (never overwriting existing files or duplicate shot names).
 *   Use a fresh output directory per round.
 */
import { closeSync, constants, lstatSync, mkdirSync, openSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const READ_ONLY_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DARWIN_OS_ROOT_ALIASES = new Set(['/tmp', '/var', '/etc']);

function printUsage() {
  console.log([
    'Usage: node capture.mjs <baseUrl> <outDir> <before|after> [--steps <steps.mjs>] [--allow-writes]',
    '',
    'Captures matched PNG screenshots and .txt visible-text dumps for UX Gate 1 / Gate 2.',
    '',
    'Options:',
    '  --steps <file.mjs>  Custom click-through steps module (export default async ({ baseUrl, openPage, shot }) => ...)',
    '  --allow-writes      Allow mutating HTTP requests and service workers (blocked context-wide by default)',
    '  -h, --help          Show this help message',
    '',
    'Note: Always serve disposable fixture data if your app can mutate state via WebSockets or GET routes.',
  ].join('\n'));
}

export function parseArgs(argv) {
  const positional = [];
  let stepsFile = null;
  let allowWrites = false;
  let help = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      help = true;
    } else if (arg === '--allow-writes') {
      allowWrites = true;
    } else if (arg === '--steps') {
      const next = argv[++i];
      if (!next) throw new Error('Missing file path after --steps.');
      stepsFile = next;
    } else if (arg.startsWith('--steps=')) {
      stepsFile = arg.slice('--steps='.length);
      if (!stepsFile) throw new Error('Missing file path after --steps=.');
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positional.push(arg);
    }
  }

  return { positional, stepsFile, allowWrites, help };
}

export function sanitizeShotName(name) {
  const safe = String(name)
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '');
  if (!safe) {
    throw new Error(`Invalid empty shot name: ${JSON.stringify(name)}`);
  }
  return safe;
}

export function ensureSafeOutputDir(dirPath) {
  const resolved = path.resolve(dirPath);
  const { root } = path.parse(resolved);
  const relative = resolved.slice(root.length);
  const segments = relative.split(path.sep).filter(Boolean);

  // Walk every path component from root to target so no symlinked ancestor (even above an existing
  // directory) can redirect writes outside the intended tree. On macOS only, allow OS root aliases.
  let cursor = root;
  for (let i = 0; i < segments.length; i++) {
    cursor = path.join(cursor, segments[i]);
    let stat;
    try {
      stat = lstatSync(cursor);
    } catch (err) {
      if (err && typeof err === 'object' && 'code' in err && err.code === 'ENOENT') {
        try {
          mkdirSync(cursor);
        } catch (mkdirErr) {
          if (!(mkdirErr && typeof mkdirErr === 'object' && 'code' in mkdirErr && mkdirErr.code === 'EEXIST')) {
            throw mkdirErr;
          }
        }
        stat = lstatSync(cursor);
      } else {
        throw err;
      }
    }
    const allowedDarwinAlias = process.platform === 'darwin' && i === 0 && DARWIN_OS_ROOT_ALIASES.has(cursor);
    if (stat.isSymbolicLink() && !allowedDarwinAlias) {
      throw new Error(`Output directory must be a real non-symlink directory: ${cursor}`);
    }
    if (!stat.isDirectory() && !(stat.isSymbolicLink() && allowedDarwinAlias)) {
      throw new Error(`Output directory path component is not a directory: ${cursor}`);
    }
  }
  return resolved;
}

function openExclusive(filePath) {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  try {
    return openSync(filePath, flags, 0o644);
  } catch (err) {
    if (err && typeof err === 'object' && 'code' in err && err.code === 'EEXIST') {
      throw new Error(`Output file already exists (use a fresh output directory or remove previous captures): ${filePath}`);
    }
    throw err;
  }
}

export function writeExclusiveFile(filePath, data) {
  let fd;
  let created = false;
  try {
    fd = openExclusive(filePath);
    created = true;
    writeFileSync(fd, data);
  } catch (err) {
    if (fd !== undefined) {
      try { closeSync(fd); } catch {}
      fd = undefined;
    }
    if (created) {
      try { unlinkSync(filePath); } catch {}
    }
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

export function assertOutputDirUnchanged(resolvedDir, expectedIdentity) {
  ensureSafeOutputDir(resolvedDir);
  if (!expectedIdentity) return;
  const current = lstatSync(resolvedDir, { bigint: true });
  if (current.dev !== expectedIdentity.dev || current.ino !== expectedIdentity.ino) {
    throw new Error(`Output directory changed during capture: ${resolvedDir}`);
  }
}

export function writeExclusivePair(firstPath, firstData, secondPath, secondData, options = {}) {
  const { fsOps = {}, verifyDir } = options;
  const openFn = fsOps.openExclusive ?? openExclusive;
  const writeFn = fsOps.writeFileSync ?? writeFileSync;
  const closeFn = fsOps.closeSync ?? closeSync;
  const unlinkFn = fsOps.unlinkSync ?? unlinkSync;

  const created = [];
  let primaryError;

  const closeAll = () => {
    let closeError;
    for (const entry of created) {
      if (entry.closed) continue;
      entry.closed = true;
      try {
        closeFn(entry.fd);
      } catch (err) {
        if (!closeError) closeError = err;
      }
    }
    return closeError;
  };

  const rollback = () => {
    const rollbackErrors = [];
    for (let i = created.length - 1; i >= 0; i--) {
      const entry = created[i];
      try {
        verifyDir?.();
        unlinkFn(entry.filePath);
      } catch (err) {
        rollbackErrors.push(err);
      }
    }
    return rollbackErrors;
  };

  try {
    verifyDir?.();
    const firstFd = openFn(firstPath);
    created.push({ fd: firstFd, filePath: firstPath, closed: false });
    verifyDir?.();
    const secondFd = openFn(secondPath);
    created.push({ fd: secondFd, filePath: secondPath, closed: false });

    writeFn(firstFd, firstData);
    writeFn(secondFd, secondData);
  } catch (err) {
    primaryError = err;
  }

  const closeError = closeAll();
  if (!primaryError && closeError) {
    primaryError = closeError;
  }

  if (primaryError) {
    const rollbackErrors = rollback();
    if (rollbackErrors.length > 0) {
      const details = rollbackErrors.map((e) => (e instanceof Error ? e.message : String(e))).join('; ');
      throw new Error(`${primaryError instanceof Error ? primaryError.message : String(primaryError)} (rollback failed: ${details})`);
    }
    throw primaryError;
  }
}

async function loadPlaywright() {
  try {
    const req = createRequire(path.join(process.cwd(), 'package.json'));
    return req('playwright');
  } catch {
    try {
      return await import('playwright');
    } catch {
      throw new Error(
        'Could not resolve "playwright" from the current directory. Run this script from the package that has Playwright installed (for example `cd gui && node <skill-dir>/scripts/capture.mjs ...`).',
      );
    }
  }
}

async function defaultSteps({ baseUrl, openPage, shot }) {
  const views = [
    { name: '01-home-1440-light', width: 1440, height: 900, scheme: 'light' },
    { name: '02-home-1100-dark', width: 1100, height: 700, scheme: 'dark' },
    { name: '03-home-420-light', width: 420, height: 844, scheme: 'light' },
  ];
  for (const view of views) {
    const { ctx, page } = await openPage(view.width, view.height, view.scheme);
    try {
      await page.goto(`${baseUrl}/`, { waitUntil: 'domcontentloaded' });
      await page.waitForLoadState('networkidle', { timeout: 4000 }).catch(() => {});
      await page.waitForTimeout(800);
      await shot(page, view.name);
    } finally {
      await ctx.close();
    }
  }
}

async function main() {
  const { positional, stepsFile, allowWrites, help } = parseArgs(process.argv.slice(2));
  if (help) {
    printUsage();
    return;
  }

  const [rawUrl, outDir, tag] = positional;
  if (!rawUrl || !outDir || (tag !== 'before' && tag !== 'after')) {
    printUsage();
    process.exitCode = 1;
    return;
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid base URL: ${rawUrl}`);
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error(`Base URL must use http:// or https:// (got ${parsedUrl.protocol}).`);
  }
  const baseUrl = rawUrl.replace(/\/+$/, '');
  const resolvedOut = ensureSafeOutputDir(outDir);
  const outDirStat = lstatSync(resolvedOut, { bigint: true });
  const verifyOutputDir = () => assertOutputDirUnchanged(resolvedOut, { dev: outDirStat.dev, ino: outDirStat.ino });

  let runSteps = defaultSteps;
  if (stepsFile) {
    const mod = await import(pathToFileURL(path.resolve(stepsFile)).href);
    if (typeof mod.default !== 'function') {
      throw new Error(`Steps module ${stepsFile} must export a default async function.`);
    }
    runSteps = mod.default;
  }

  const seenShotKeys = new Set();
  const { chromium } = await loadPlaywright();
  const browser = await chromium.launch();
  try {
    async function openPage(width, height, colorScheme = 'light') {
      const ctx = await browser.newContext({
        viewport: { width, height },
        colorScheme,
        ...(allowWrites ? {} : { serviceWorkers: 'block' }),
      });
      if (!allowWrites) {
        // Context-wide interception covers the primary page and any popups before navigation starts.
        await ctx.route('**/*', (route) =>
          READ_ONLY_HTTP_METHODS.has(route.request().method().toUpperCase())
            ? route.continue()
            : route.fulfill({ status: 403, contentType: 'application/json', body: '{}' }),
        );
      }
      const page = await ctx.newPage();
      return { ctx, page };
    }

    async function shot(page, name, options = {}) {
      const { fullPage = false, settleMs = 300 } = options;
      const safeName = sanitizeShotName(name);
      const dedupeKey = `${tag}-${safeName}`.toLowerCase();
      if (seenShotKeys.has(dedupeKey)) {
        throw new Error(`Duplicate shot name (case-insensitive collision after sanitization): "${name}" -> "${tag}-${safeName}"`);
      }
      seenShotKeys.add(dedupeKey);

      const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
      // Park the cursor near the bottom edge so accidental hover tooltips do not obscure the UI.
      await page.mouse.move(Math.round(viewport.width * 0.6), Math.max(0, viewport.height - 2));
      if (settleMs > 0) await page.waitForTimeout(settleMs);

      const pngBytes = await page.screenshot({ fullPage });
      const textBytes = Buffer.from(await page.locator('body').innerText(), 'utf8');
      const pngPath = path.join(resolvedOut, `${tag}-${safeName}.png`);
      const txtPath = path.join(resolvedOut, `${tag}-${safeName}.txt`);
      writeExclusivePair(pngPath, pngBytes, txtPath, textBytes, { verifyDir: verifyOutputDir });
    }

    await runSteps({ baseUrl, openPage, shot, outDir: resolvedOut, tag });
  } finally {
    await browser.close();
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  const selfPath = fileURLToPath(import.meta.url);
  try {
    return realpathSync(process.argv[1]) === realpathSync(selfPath);
  } catch {
    return path.resolve(process.argv[1]) === path.resolve(selfPath);
  }
}

if (isMainModule()) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
