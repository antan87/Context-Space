import { execFileSync } from 'node:child_process';
// electron-builder afterPack hook. Fails the build if the bundled backend is
// missing its manifest or runtime dependencies in the packed output, so an
// installer whose backend can't start (ERR_MODULE_NOT_FOUND at launch — as
// shipped once when resources/backend arrived without node_modules) can never
// be produced silently again.
import { existsSync, chmodSync, statSync } from 'node:fs';
import path from 'node:path';
import { findBundledAgentPackages } from './bundled-agent-packages.mjs';

/**
 * @param {{ appOutDir: string, packager: any, electronPlatformName: string }} context
 */
export default async function verifyBackend(context) {
  const { appOutDir, packager, electronPlatformName } = context;

  // Platform-correct resources dir. electron-builder exposes a helper; fall
  // back to the known layout if that internal API ever changes.
  let resourcesDir;
  if (typeof packager?.getResourcesDir === 'function') {
    resourcesDir = packager.getResourcesDir(appOutDir);
  } else if (electronPlatformName === 'darwin') {
    const productFilename = packager?.appInfo?.productFilename ?? 'NexusFlow';
    resourcesDir = path.join(appOutDir, `${productFilename}.app`, 'Contents', 'Resources');
  } else {
    resourcesDir = path.join(appOutDir, 'resources');
  }

  const backendDir = path.join(resourcesDir, 'backend');
  const required = [
    'package.json',
    path.join('dist', 'desktop-server.js'),
    path.join('dist', 'desktop-server.bundle.js'),
    path.join('node_modules', 'node-pty'),
    path.join('dist', 'terminal', 'smoke.js'),
    path.join('node_modules', 'hono'),
    path.join('node_modules', '@hono', 'node-server'),
  ];
  const missing = required.filter((rel) => !existsSync(path.join(backendDir, rel)));

  if (missing.length > 0) {
    throw new Error(
      `[verify-backend] packaged backend is incomplete at ${backendDir}\n` +
        `  missing: ${missing.join(', ')}\n` +
        '  The app would launch with a dead backend. Check desktop/scripts/prepare-backend.mjs ' +
        'and build.extraResources.',
    );
  }

  const bundledAgents = findBundledAgentPackages(path.join(backendDir, 'node_modules'));
  if (bundledAgents.length > 0) {
    throw new Error(
      `[verify-backend] bundled agent binaries must not ship in the desktop backend at ${backendDir}\n` +
        `  forbidden: ${bundledAgents.map((entry) => entry.relativePath).join(', ')}\n` +
        '  The desktop app uses the user-installed Claude Code and Codex CLIs. ' +
        'Check desktop/scripts/prepare-backend.mjs.',
    );
  }
  // node-pty 1.1.0's Darwin npm tarball records spawn-helper as 0644. The
  // packaged copy must be executable before the Electron-as-Node smoke runs.
  if (electronPlatformName === 'darwin') {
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
  // Test loading AND spawning with the packaged Electron binary. Native N-API
  // compatibility is verified here instead of assuming the staging Node ABI.
  const product = packager?.appInfo?.productFilename ?? 'ContextSpace';
  const executable = electronPlatformName === 'darwin'
    ? path.join(appOutDir, `${product}.app`, 'Contents', 'MacOS', product)
    : path.join(appOutDir, electronPlatformName === 'win32' ? `${product}.exe` : 'contextspace-desktop');
  execFileSync(executable, [path.join(backendDir, 'dist', 'terminal', 'smoke.js')], {
    cwd: backendDir,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', NODE_OPTIONS: '' },
    stdio: 'inherit', timeout: 20_000,
  });
  console.log(`[verify-backend] OK — bundled backend complete at ${backendDir}`);
}
