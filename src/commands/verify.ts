/**
 * @module commands/verify
 * CLI command `ctxspace verify` — executes mechanical verification gates
 * across repositories in a workspace and records cryptographic/SHA-anchored proof.
 */

import chalk from 'chalk';

import { verifyWorkspace, type VerifyWorkspaceOptions } from '../core/workspace/verify.js';
import { resolveWorkspaceInteractive } from '../core/workspace/resolve-workspace.js';
import { refreshWorkspace } from '../workspaces/refresh.js';
import { BRAND_NAME } from '../utils/constants.js';
import { loadFeatureConfig } from '../core/workspace/workspace.js';
import { workspaceTestCommand } from '../core/workspace/test-command.js';
import { describeWait } from '../core/workspace/test-turn.js';

export interface VerifyCommandOptions {
  repo?: string;
  tag?: string;
  filter?: string;
  command?: string;
  save?: boolean;
  timeout?: string;
  allowDirty?: boolean;
  json?: boolean;
}

export async function verifyCommand(
  workspaceArg: string | undefined,
  options: VerifyCommandOptions = {},
): Promise<void> {
  const workspacePath = await resolveWorkspaceInteractive(workspaceArg, 'Select a workspace to verify:');
  if (!workspacePath) return;

  if (options.save) {
    if (!options.repo || !options.command?.trim()) {
      throw new Error('--save requires both --repo <name> and --command <cmd>.');
    }
    await refreshWorkspace(workspacePath, {
      saveTestCommand: { repoName: options.repo, command: options.command },
    });
    if (!options.json) console.log(`Saved the test command for ${options.repo} in this workspace.`);
    const feature = await loadFeatureConfig(workspacePath);
    const activeCommand = feature && workspaceTestCommand(feature, options.repo);
    if (activeCommand && activeCommand.source !== 'saved for this workspace') {
      console.warn(`Warning: ${activeCommand.source} takes precedence for ${options.repo}. The saved command will be used once that source is removed.`);
    }
  }

  const verifyOpts: VerifyWorkspaceOptions = {
    repoName: options.repo,
    tag: options.tag,
    filter: options.filter,
    command: options.command,
    allowDirty: options.allowDirty,
    timeoutMs: options.timeout ? parseInt(options.timeout, 10) * 1000 : undefined,
    // On stderr, so --json stays one JSON document.
    onWait: (holder) => console.error(`${describeWait(holder)} This run starts by itself after it.`),
  };

  if (!options.json) {
    console.log(chalk.bold.cyan(`\n🧪 ${BRAND_NAME} — Mechanical Verification Gate\n`));
    console.log(chalk.dim('Executing test gates and recording verification proof in workspace state...'));
  }

  const report = await verifyWorkspace(workspacePath, verifyOpts);

  // Historically a passing command on a dirty tree exits successfully, while
  // the progression gate still requires clean proof unless explicitly allowed.
  const exitCode = report.overallStatus === 'pass_dirty' || report.canProgress ? 0 : 1;
  if (exitCode !== 0) process.exitCode = exitCode;
  const progressBlockedReason = report.overallStatus === 'pass_dirty' && !report.canProgress
    ? 'Tests passed, so verify exits 0. Commit or clean up the changes and rerun, or use --allow-dirty to permit progress.'
    : undefined;

  if (options.json) {
    console.log(JSON.stringify({ ...report, exitCode, progressBlockedReason }, null, 2));
    return;
  }

  console.log();
  for (const repo of report.repos) {
    const timeStr = `${(repo.durationMs / 1000).toFixed(1)}s`;
    const shaStr = repo.headSha && repo.headSha !== 'unknown' ? `@ ${repo.headSha.slice(0, 7)}` : '';

    const command = `\`${repo.command}\`${repo.commandSource ? ` (${repo.commandSource})` : ''}`;

    switch (repo.status) {
      case 'pass':
        console.log(chalk.green(`  ✔ ${chalk.bold(repo.repoName)}: ${command} passed in ${timeStr} ${chalk.dim(shaStr)}`));
        break;

      case 'pass_dirty': {
        const files = repo.dirtyFiles ?? [];
        console.log(chalk.yellow(`  ⚠ ${chalk.bold(repo.repoName)}: ${command} passed, but the working tree is dirty (${files.length} uncommitted files).`));
        for (const file of files.slice(0, 5)) console.log(`    ${file}`);
        if (files.length > 5) console.log(`    … and ${files.length - 5} more`);
        console.log(chalk.dim('    Review these changes before finishing. Commit or clean up the changes and rerun for clean proof.'));
        break;
      }

      case 'fail': {
        const reason = repo.error ?? (repo.exitCode ? `exit code ${repo.exitCode}` : 'could not confirm verification proof');
        console.log(chalk.red(`  ✖ ${chalk.bold(repo.repoName)}: ${command} failed in ${timeStr}. ${reason}`));
        if (repo.stderr || repo.stdout) {
          const outputSnippet = (repo.stderr || repo.stdout || '')
            .split('\n')
            .filter(Boolean)
            .slice(-10)
            .join('\n    ');
          if (outputSnippet) {
            console.log(chalk.dim(`    Output:\n    ${outputSnippet}`));
          }
        }
        break;
      }

      case 'timeout':
        console.log(chalk.red(`  ✖ ${chalk.bold(repo.repoName)}: ${command} timed out after ${timeStr}`));
        break;

      case 'no-tests':
        console.log(chalk.dim(`  ○ ${chalk.bold(repo.repoName)}: no test command found (skipped)`));
        break;

      case 'skipped':
        console.log(chalk.dim(`  ○ ${chalk.bold(repo.repoName)}: skipped`));
        break;
    }
  }

  console.log();
  switch (report.overallStatus) {
    case 'pass':
      console.log(chalk.bold.green(`✅ Verification Gate PASSED. All suites succeeded on clean commits.\n`));
      break;
    case 'pass_dirty':
      console.log(chalk.bold.yellow('⚠ Verification Gate PASSED with uncommitted changes.'));
      if (progressBlockedReason) console.log(chalk.dim(`   ${progressBlockedReason}\n`));
      break;
    case 'fail':
      console.log(chalk.bold.red(`❌ Verification Gate FAILED. Resolve the cause above before finishing.\n`));
      break;
    case 'timeout':
      console.log(chalk.bold.red(`❌ Verification Gate TIMED OUT.\n`));
      break;
    case 'no-tests':
      console.log(chalk.yellow(`ℹ No tests detected across workspace repositories.\n`));
      break;
  }
}
