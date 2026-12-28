import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import verifyBackend from './verify-backend.mjs';

let tmpRoot: string;

beforeEach(async () => {
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'cs-backend-pkg-'));
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true });
});

async function putFile(root: string, relative: string, content = 'stub', executable = false): Promise<void> {
  const full = path.join(root, relative);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content, executable ? { mode: 0o755 } : undefined);
  if (executable && process.platform !== 'win32') await fs.chmod(full, 0o755);
}

async function createPackedAppFixture(root: string): Promise<{ appOutDir: string; backendDir: string }> {
  const appOutDir = path.join(root, 'app-out');
  const backendDir = path.join(appOutDir, 'resources', 'backend');

  // Required files checked by verify-backend.mjs
  await putFile(backendDir, 'package.json', '{"name":"@mrpatronz/nexusflow"}');
  await putFile(backendDir, 'dist/desktop-server.js', '// server');
  await putFile(backendDir, 'dist/desktop-server.bundle.js', '// server bundle');
  await putFile(backendDir, 'dist/terminal/smoke.js', '// smoke');
  await putFile(backendDir, 'node_modules/node-pty/package.json', '{"name":"node-pty"}');
  await putFile(backendDir, 'node_modules/hono/package.json', '{"name":"hono"}');
  await putFile(backendDir, 'node_modules/@hono/node-server/package.json', '{"name":"@hono/node-server"}');

  // JS SDK packages that MUST stay
  await putFile(backendDir, 'node_modules/@anthropic-ai/claude-agent-sdk/package.json', '{"name":"@anthropic-ai/claude-agent-sdk"}');
  await putFile(backendDir, 'node_modules/@openai/codex/package.json', '{"name":"@openai/codex"}');
  await putFile(backendDir, 'node_modules/@openai/codex-sdk/package.json', '{"name":"@openai/codex-sdk"}');

  // Fake packaged Electron binary so verifyBackend's terminal smoke check completes cleanly
  const exeName = process.platform === 'win32' ? 'ContextSpace.exe' : 'contextspace-desktop';
  const exeContent = process.platform === 'win32' ? '@echo off\r\nexit /b 0\r\n' : '#!/bin/sh\nexit 0\n';
  await putFile(appOutDir, exeName, exeContent, true);

  return { appOutDir, backendDir };
}

describe('desktop backend packaging without bundled agent binaries', () => {
  it('prepareBackend stages the backend and prunes all platform Claude and Codex binary packages (incl. nested & symlinks) while keeping JS SDKs and other native deps', async () => {
    const repoRoot = path.join(tmpRoot, 'repo');
    const backendDir = path.join(tmpRoot, 'staged-backend');
    await putFile(repoRoot, 'dist/index.js', '// cli');
    await putFile(repoRoot, 'dist/desktop-server.js', '// server');
    await putFile(repoRoot, 'package.json', '{"name":"@mrpatronz/nexusflow"}');
    await putFile(repoRoot, 'package-lock.json', '{}');

    const kept = [
      '@anthropic-ai/claude-agent-sdk/package.json',
      '@openai/codex/package.json',
      '@openai/codex-sdk/package.json',
      '@agentclientprotocol/claude-agent-acp/package.json',
      '@agentclientprotocol/codex-acp/package.json',
      'node-pty/package.json',
      'hono/package.json',
    ];
    const removed = [
      '@anthropic-ai/claude-agent-sdk-linux-x64/claude',
      '@anthropic-ai/claude-agent-sdk-linux-arm64-musl/claude',
      '@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
      '@anthropic-ai/claude-agent-sdk-win32-x64/claude.exe',
      '@openai/codex-linux-x64/vendor/codex',
      '@openai/codex-darwin-arm64/vendor/codex',
      '@openai/codex-win32-x64/vendor/codex.exe',
      '@agentclientprotocol/codex-acp/node_modules/@openai/codex-linux-arm64/vendor/codex',
    ];

    const externalTarget = path.join(tmpRoot, 'external-bundled-codex');
    await putFile(externalTarget, 'vendor/codex', 'external-binary');

    const mod = await import('./prepare-backend.mjs') as {
      prepareBackend: (opts: {
        repoRoot: string;
        backendDir: string;
        skipBuild: boolean;
        run: (cmd: string, cwd: string) => void;
      }) => { backendDir: string; pruned: Array<{ packageName: string; relativePath: string }> };
      parseCliArgs: (argv: string[]) => { backendDir?: string; skipBuild: boolean };
    };

    const { mkdirSync, symlinkSync, writeFileSync } = await import('node:fs');
    const commands: Array<{ cmd: string; cwd: string }> = [];
    const result = mod.prepareBackend({
      repoRoot,
      backendDir,
      skipBuild: true,
      run: (cmd, cwd) => {
        commands.push({ cmd, cwd });
        const nm = path.join(cwd, 'node_modules');
        for (const rel of [...kept, ...removed]) {
          const full = path.join(nm, rel);
          mkdirSync(path.dirname(full), { recursive: true });
          writeFileSync(full, 'stub');
        }
        // Also simulate a symlinked bundled platform package; must be removed without deleting target
        if (process.platform !== 'win32') {
          symlinkSync(externalTarget, path.join(nm, '@openai', 'codex-linux-arm64'));
        }
      },
    });

    expect(commands).toEqual([{ cmd: 'npm ci --omit=dev', cwd: backendDir }]);
    const expectedRemovedCount = process.platform === 'win32' ? removed.length : removed.length + 1;
    expect(result.pruned.length).toBe(expectedRemovedCount);

    const nodeModulesDir = path.join(backendDir, 'node_modules');
    for (const rel of removed) {
      await expect(fs.access(path.join(nodeModulesDir, rel))).rejects.toThrow();
    }
    if (process.platform !== 'win32') {
      await expect(fs.lstat(path.join(nodeModulesDir, '@openai', 'codex-linux-arm64'))).rejects.toThrow();
      // Symlink target outside node_modules must stay intact
      await expect(fs.access(path.join(externalTarget, 'vendor/codex'))).resolves.toBeUndefined();
    }
    for (const rel of kept) {
      await expect(fs.access(path.join(nodeModulesDir, rel))).resolves.toBeUndefined();
    }

    // parseCliArgs must refuse empty or flag-like --out-dir values so it never wipes cwd
    expect(() => mod.parseCliArgs(['--out-dir='])).toThrow(/--out-dir requires a path/);
    expect(() => mod.parseCliArgs(['--out-dir', '--skip-build'])).toThrow(/--out-dir requires a path/);
  });

  it('verify-backend fails when a bundled Claude platform package is present', async () => {
    const { appOutDir, backendDir } = await createPackedAppFixture(tmpRoot);
    await putFile(backendDir, 'node_modules/@anthropic-ai/claude-agent-sdk-linux-x64/claude', 'binary');

    await expect(
      verifyBackend({
        appOutDir,
        packager: { appInfo: { productFilename: 'ContextSpace' } },
        electronPlatformName: process.platform === 'win32' ? 'win32' : 'linux',
      }),
    ).rejects.toThrow(/claude-agent-sdk-linux-x64/);
  });

  it('verify-backend fails when a bundled Codex platform package is present (including nested)', async () => {
    const { appOutDir, backendDir } = await createPackedAppFixture(tmpRoot);
    await putFile(
      backendDir,
      'node_modules/@agentclientprotocol/codex-acp/node_modules/@openai/codex-win32-x64/vendor/codex.exe',
      'binary',
    );

    await expect(
      verifyBackend({
        appOutDir,
        packager: { appInfo: { productFilename: 'ContextSpace' } },
        electronPlatformName: process.platform === 'win32' ? 'win32' : 'linux',
      }),
    ).rejects.toThrow(/codex-win32-x64/);
  });

  it.skipIf(process.platform === 'win32')('verify-backend fails when a bundled package is a symlink', async () => {
    const { appOutDir, backendDir } = await createPackedAppFixture(tmpRoot);
    const targetDir = path.join(tmpRoot, 'external-claude');
    await putFile(targetDir, 'claude', 'binary');
    await fs.symlink(targetDir, path.join(backendDir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk-linux-arm64'));

    await expect(
      verifyBackend({
        appOutDir,
        packager: { appInfo: { productFilename: 'ContextSpace' } },
        electronPlatformName: 'linux',
      }),
    ).rejects.toThrow(/claude-agent-sdk-linux-arm64/);
  });

  it.skipIf(process.platform === 'win32')('verify-backend passes when bundled agent binaries are absent and required files are present', async () => {
    const { appOutDir } = await createPackedAppFixture(tmpRoot);

    await expect(
      verifyBackend({
        appOutDir,
        packager: { appInfo: { productFilename: 'ContextSpace' } },
        electronPlatformName: 'linux',
      }),
    ).resolves.toBeUndefined();
  });

  it('prepareBackend refuses out-dir equal to, containing, or inside the repo (other than desktop/backend) and non-empty unrelated dirs before deleting anything', async () => {
    const repoRoot = path.join(tmpRoot, 'repo');
    await putFile(repoRoot, 'dist/index.js', '// cli');
    await putFile(repoRoot, 'dist/desktop-server.js', '// server');
    await putFile(repoRoot, 'src/index.ts', '// source');
    await putFile(repoRoot, 'desktop/scripts/prepare-backend.mjs', '// script');
    await putFile(repoRoot, 'package.json', '{"name":"@mrpatronz/nexusflow"}');
    await putFile(repoRoot, 'package-lock.json', '{}');

    const unrelatedDir = path.join(tmpRoot, 'unrelated');
    await putFile(unrelatedDir, 'notes.txt', 'keep me');

    const mod = await import('./prepare-backend.mjs') as {
      prepareBackend: (opts: {
        repoRoot: string;
        backendDir?: string;
        skipBuild: boolean;
        run: (cmd: string, cwd: string) => void;
      }) => { backendDir: string; pruned: Array<{ packageName: string; relativePath: string }> };
    };

    const noopRun = () => {};

    // 1. Out-dir is the repo itself
    expect(() => mod.prepareBackend({ repoRoot, backendDir: repoRoot, skipBuild: true, run: noopRun })).toThrow(/refus|out-dir|repository|repo/i);
    await expect(fs.readFile(path.join(repoRoot, 'src/index.ts'), 'utf8')).resolves.toBe('// source');

    // 2. Out-dir contains the repo (ancestor)
    expect(() => mod.prepareBackend({ repoRoot, backendDir: tmpRoot, skipBuild: true, run: noopRun })).toThrow(/refus|out-dir|repository|repo/i);
    await expect(fs.readFile(path.join(repoRoot, 'src/index.ts'), 'utf8')).resolves.toBe('// source');

    // 3. Out-dir is inside the repo (not desktop/backend)
    expect(() => mod.prepareBackend({ repoRoot, backendDir: path.join(repoRoot, 'src'), skipBuild: true, run: noopRun })).toThrow(/refus|out-dir|repository|repo/i);
    expect(() => mod.prepareBackend({ repoRoot, backendDir: path.join(repoRoot, 'desktop'), skipBuild: true, run: noopRun })).toThrow(/refus|out-dir|repository|repo/i);
    await expect(fs.readFile(path.join(repoRoot, 'src/index.ts'), 'utf8')).resolves.toBe('// source');
    await expect(fs.readFile(path.join(repoRoot, 'desktop/scripts/prepare-backend.mjs'), 'utf8')).resolves.toBe('// script');

    // 4. Out-dir is an unrelated non-empty directory outside the repo
    expect(() => mod.prepareBackend({ repoRoot, backendDir: unrelatedDir, skipBuild: true, run: noopRun })).toThrow(/refus|empty|staged/i);
    await expect(fs.readFile(path.join(unrelatedDir, 'notes.txt'), 'utf8')).resolves.toBe('keep me');

    const repoAlias = path.join(tmpRoot, 'repo-alias');
    await fs.symlink(repoRoot, repoAlias, 'junction');
    const build = () => { throw new Error('validation should precede the build'); };
    expect(() => mod.prepareBackend({
      repoRoot, backendDir: path.join(repoAlias, 'new-output'), skipBuild: false, run: build,
    })).toThrow(/Refusing --out-dir/);
    await expect(fs.stat(path.join(repoRoot, 'new-output'))).rejects.toMatchObject({ code: 'ENOENT' });

    // 5. Dedicated desktop/backend subfolder AND empty/previously-staged external dir are allowed
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const stubInstall = (_cmd: string, cwd: string) => {
      for (const rel of ['node-pty/package.json', 'hono/package.json']) {
        const full = path.join(cwd, 'node_modules', rel);
        mkdirSync(path.dirname(full), { recursive: true });
        writeFileSync(full, '{}');
      }
    };
    const defaultResult = mod.prepareBackend({ repoRoot, skipBuild: true, run: stubInstall });
    expect(defaultResult.backendDir).toBe(path.join(repoRoot, 'desktop', 'backend'));
    // Re-running over previously staged desktop/backend succeeds
    expect(() => mod.prepareBackend({ repoRoot, skipBuild: true, run: stubInstall })).not.toThrow();

    // Empty external dir succeeds, and re-running over previously staged external dir succeeds
    const emptyExternal = path.join(tmpRoot, 'empty-out');
    await fs.mkdir(emptyExternal, { recursive: true });
    expect(() => mod.prepareBackend({ repoRoot, backendDir: emptyExternal, skipBuild: true, run: stubInstall })).not.toThrow();
    await fs.unlink(path.join(emptyExternal, '.contextspace-backend-stage'));
    await putFile(emptyExternal, 'package.json', '{"name":"@mrpatronz/nexusflow","version":"0.0.1"}');
    expect(() => mod.prepareBackend({ repoRoot, backendDir: emptyExternal, skipBuild: true, run: stubInstall })).not.toThrow();

    const interrupted = path.join(tmpRoot, 'interrupted');
    expect(() => mod.prepareBackend({
      repoRoot, backendDir: interrupted, skipBuild: true, run: () => { throw new Error('install interrupted'); },
    })).toThrow('install interrupted');
    expect(() => mod.prepareBackend({ repoRoot, backendDir: interrupted, skipBuild: true, run: stubInstall })).not.toThrow();

    if (process.platform !== 'win32') {
      const markerTarget = path.join(tmpRoot, '.contextspace-backend-stage');
      const linkedStage = path.join(tmpRoot, 'linked-stage');
      await fs.writeFile(markerTarget, 'ContextSpace backend stage\n');
      await fs.mkdir(linkedStage);
      const markerLink = path.join(linkedStage, '.contextspace-backend-stage');
      await fs.symlink(markerTarget, markerLink);

      expect(() => mod.prepareBackend({ repoRoot, backendDir: linkedStage, skipBuild: true, run: stubInstall }))
        .toThrow(/Refusing --out-dir/);
      await expect(fs.readlink(markerLink)).resolves.toBe(markerTarget);
    }
  });

  it.skipIf(process.platform === 'win32' || (typeof process.getuid === 'function' && process.getuid() === 0))(
    'findBundledAgentPackages fails clearly on an unreadable directory instead of silently skipping it',
    async () => {
      const { findBundledAgentPackages } = await import('./bundled-agent-packages.mjs') as {
        findBundledAgentPackages: (dir: string) => unknown[];
      };
      const nodeModules = path.join(tmpRoot, 'unreadable-nm');
      const scopedDir = path.join(nodeModules, '@openai');
      await fs.mkdir(scopedDir, { recursive: true });
      await fs.chmod(scopedDir, 0o000);
      try {
        expect(() => findBundledAgentPackages(nodeModules)).toThrow(/cannot|permission|EACCES|@openai/i);
      } finally {
        await fs.chmod(scopedDir, 0o755);
      }
    },
  );
});
