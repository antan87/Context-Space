import chalk from 'chalk';

import { getWorkspaceProgress } from '../core/board/progress.js';
import { resolveWorkspaceInteractive } from '../core/workspace/resolve-workspace.js';
import { BRAND_NAME } from '../utils/constants.js';

function yesNo(value: boolean | undefined): string {
  if (value === undefined) return '—';
  return value ? 'yes' : 'no';
}

export async function progressCommand(workspaceArg?: string, options: { json?: boolean } = {}): Promise<void> {
  const workspacePath = await resolveWorkspaceInteractive(workspaceArg, 'Select a workspace:');
  if (!workspacePath) return;
  const report = await getWorkspaceProgress(workspacePath);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(chalk.bold.cyan(`\n📈 ${BRAND_NAME} — Live Implementation Progress\n`));
  console.log('Repo\tBranch\tExpected\tAligned\tClean\tPushed\tPR');
  for (const repo of report.repos) {
    console.log([
      repo.name,
      repo.branch ?? '—',
      repo.expectedBranch,
      yesNo(repo.onExpectedBranch && repo.branchExists),
      yesNo(repo.clean),
      yesNo(repo.pushed),
      repo.pullRequest?.state ?? '—',
    ].join('\t'));
  }
  console.log();
}
