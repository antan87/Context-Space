/**
 * @module commands/desktop
 * Launches the desktop app, and installs the packaged one on Windows and Linux.
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import chalk from 'chalk';

import { desktopProjectDir, installDesktop } from '../core/app/desktop-install.js';
import { BRAND_NAME, CLI_NAME } from '../utils/constants.js';

/**
 * Launches the ContextSpace Electron desktop app via `npm start` in the desktop
 * project. Spawns detached so the CLI returns while the app keeps running.
 */
export async function desktopCommand(): Promise<void> {
  console.log(chalk.bold.cyan(`\n🖥️  ${BRAND_NAME} — Desktop App\n`));

  const desktopDir = desktopProjectDir();

  // 1. If running inside a source checkout where desktop/main.js exists:
  if (existsSync(path.join(desktopDir, 'main.js'))) {
    if (!existsSync(path.join(desktopDir, 'node_modules'))) {
      console.log(chalk.yellow('Desktop dependencies are not installed.\n'));
      console.log(chalk.white('Install them first:\n'));
      console.log(chalk.green('  cd desktop && npm install\n'));
      return;
    }

    console.log(chalk.dim('Launching the desktop app from source checkout…'));

    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'npm.cmd' : 'npm', ['start'], {
      cwd: desktopDir,
      detached: true,
      stdio: 'ignore',
      shell: isWin,
      windowsHide: true,
    });

    child.on('error', (err) => {
      console.error(chalk.red(`  ✖ Failed to launch desktop app: ${err.message}`));
    });

    child.unref();

    console.log(chalk.green('Desktop app launched.\n'));
    console.log(chalk.dim('(Ensure the CLI is built — `npm run build` — so the app can start its backend.)\n'));
    return;
  }

  // 2. Check for an installed packaged desktop AppImage on Linux
  if (process.platform === 'linux') {
    const homeDir = os.homedir();
    const candidates = [
      path.join(homeDir, '.local', 'share', 'contextspace', 'ContextSpace.AppImage'),
      path.join(homeDir, '.local', 'share', 'nexusflow', 'NexusFlow.AppImage'),
    ];
    const installed = candidates.find((p) => existsSync(p));
    if (installed) {
      console.log(chalk.dim(`Launching installed desktop app from:\n  ${installed}…`));
      const child = spawn(installed, [], {
        detached: true,
        stdio: 'ignore',
      });
      child.on('error', (err) => {
        console.error(chalk.red(`  ✖ Failed to launch installed desktop app: ${err.message}`));
      });
      child.unref();
      console.log(chalk.green('Desktop app launched.\n'));
      return;
    }
  }

  // 3. Neither source nor installed app found: provide actionable instructions
  console.log(chalk.yellow('No installed desktop application or source checkout found.\n'));
  console.log(chalk.white('To install the desktop application, run:'));
  console.log(chalk.green(`  ${CLI_NAME} desktop install\n`));
  if (process.platform === 'linux') {
    console.log(chalk.white('Once installed, you can also launch ContextSpace from:'));
    console.log(chalk.cyan('  • Application menu: ') + chalk.white('Activities / App Grid (press Super key, search for ContextSpace)'));
    console.log(chalk.cyan('  • Terminal:         ') + chalk.green('gtk-launch contextspace') + chalk.white(' or execute the AppImage directly\n'));
  }
  console.log(chalk.dim('From a source repository checkout, run:'));
  console.log(chalk.dim('  cd desktop && npm install && npm start\n'));
}

/** Explicit, user-initiated desktop installer command. */
export async function desktopInstallCommand(): Promise<void> {
  console.log(chalk.bold.cyan(`\n🖥️  ${BRAND_NAME} — Desktop Installer\n`));
  const result = await installDesktop();
  if (result.platform === 'win32') {
    console.log(chalk.green(`✔ Downloaded and verified ${result.assetName}. Launching the Windows installer…`));
  } else {
    const desktopFile = result.desktopEntryPath
      ? path.basename(result.desktopEntryPath, '.desktop')
      : 'contextspace';
    console.log(chalk.green(`✔ Installed and verified ${result.assetName}`));
    console.log(chalk.dim(`  AppImage:      ${result.installedPath}`));
    if (result.desktopEntryPath) {
      console.log(chalk.dim(`  Desktop entry: ${result.desktopEntryPath}`));
    }
    console.log(chalk.bold('\nTo start ContextSpace Desktop:\n'));
    console.log(chalk.cyan('  • Application menu: ') + chalk.white('Open Activities (press Super / Windows key), search for ') + chalk.bold.white(BRAND_NAME) + chalk.white(', and click to launch.'));
    console.log(chalk.cyan('  • Terminal:         ') + chalk.white('Run ') + chalk.green(`gtk-launch ${desktopFile}`) + chalk.white(' or execute:\n') + chalk.dim(`                      ${result.installedPath}\n`));
    console.log(chalk.cyan(`  • CLI shortcut:     `) + chalk.white('Run ') + chalk.green(`${CLI_NAME} desktop`) + chalk.white(' anytime.\n'));
    console.log(chalk.dim('Note: This runs the packaged desktop application. If developing from a source checkout,'));
    console.log(chalk.dim('use `npm run build && cd desktop && npm start` instead.\n'));
  }
}
