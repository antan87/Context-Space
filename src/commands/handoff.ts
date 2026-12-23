import chalk from 'chalk';
import { select } from '@inquirer/prompts';
import * as path from 'node:path';

import { loadConfig } from '../core/workspace/config.js';
import { listWorkspaces, loadFeatureConfig } from '../core/workspace/workspace.js';
import { writeHandoff } from '../workspaces/handoff.js';
import { BRAND_NAME, PRIMARY_MANIFEST_FILE } from '../utils/constants.js';

/**
 * Runs the handoff command.
 * Auto-detects workspace from CWD or prompts user to select one.
 *
 * @param workspaceArg - Optional workspace path from CLI.
 */
export async function handoffCommand(workspaceArg?: string): Promise<void> {
  console.log(chalk.bold.cyan(`\n🤝 ${BRAND_NAME} — Handoff Bundle\n`));

  const workspacePath = await resolveWorkspace(workspaceArg);
  if (!workspacePath) return;

  const feature = await loadFeatureConfig(workspacePath);
  if (!feature) {
    console.error(chalk.red(`✖ Failed to load workspace configuration. Ensure contextspace.json exists.`));
    return;
  }

  console.log(chalk.cyan('Retrieving repository statuses and running analysis...'));
  const handoffFilePath = await writeHandoff(workspacePath, feature);

  console.log(chalk.green(`\n✅ Generated handoff bundle: ${chalk.bold(path.basename(handoffFilePath))}`));
  console.log(chalk.dim(`  Path: ${handoffFilePath}\n`));
}

/**
 * Resolves a workspace path.
 */
async function resolveWorkspace(workspaceArg?: string): Promise<string | null> {
  if (workspaceArg) {
    const absolutePath = path.resolve(workspaceArg);
    const feature = await loadFeatureConfig(absolutePath);
    if (feature) {
      return absolutePath;
    }
    console.error(chalk.red(`✖ Invalid workspace: No ${PRIMARY_MANIFEST_FILE} found at ${absolutePath}`));
    return null;
  }

  const cwdFeature = await loadFeatureConfig(process.cwd());
  if (cwdFeature) return cwdFeature.workspacePath;

  const config = await loadConfig();
  const workspaces = await listWorkspaces(config.workspacesDir);

  if (workspaces.length === 0) {
    console.log(chalk.yellow('No workspaces found.\n'));
    return null;
  }

  const selected = await select({
    message: 'Select a workspace:',
    choices: workspaces.map((ws) => ({
      name: `${ws.branchName} ${chalk.dim(`(${ws.repos.length} repos)`)}`,
      value: ws.workspacePath,
    })),
  });

  return selected;
}
