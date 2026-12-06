/**
 * @module commands/add-repo
 * Adds a repository (by name or path) to an existing ContextSpace workspace.
 */

import chalk from 'chalk';
import ora from 'ora';
import { search } from '@inquirer/prompts';
import * as path from 'node:path';

import { loadConfig } from '../core/config.js';
import { scanForRepos } from '../core/scanner.js';
import { listWorkspaces, loadFeatureConfig, addRepoToWorkspace } from '../core/workspace.js';
import { BRAND_NAME, CLI_NAME, PRIMARY_MANIFEST_FILE } from '../core/constants.js';
import { isInPlace } from '../utils/feature.js';
import { canonicalizePath, pathIdentityKey } from '../utils/git.js';
import { assertInteractiveTty, type TtyStreams } from '../utils/interactive-tty.js';
import { resolveRepoSpec } from '../utils/repo-resolver.js';
import type { Feature, RepoInfo } from '../types.js';

const ADD_REPO_NON_INTERACTIVE_HINT = `${CLI_NAME} add-repo <repo-name-or-path> [workspace]`;

/**
 * Returns the scanned repos that are not already part of the workspace.
 *
 * `feature.repos` holds worktree paths inside the workspace, whereas scanned
 * repos carry their original source path — so dedup must compare against
 * `feature.originalRepos`, normalizing for path separators.
 */
export function filterAvailableRepos<T extends Pick<RepoInfo, 'path'>>(
  scanned: T[],
  feature: Pick<Feature, 'originalRepos'>,
): T[] {
  const existingSourcePaths = new Set(
    (feature.originalRepos ?? []).map((p) => path.resolve(p)),
  );
  return scanned.filter((r) => !existingSourcePaths.has(path.resolve(r.path)));
}

/**
 * Returns scanned repos that `addRepoToWorkspace` can actually attach to `feature`:
 * excludes repos matching any attached repo by canonical path (including symlinks,
 * case aliases, and legacy manifests without `originalRepos`) OR colliding by basename.
 */
export async function filterEligibleRepos<T extends Pick<RepoInfo, 'path'>>(
  scanned: T[],
  feature: Pick<Feature, 'repos' | 'originalRepos'>,
): Promise<T[]> {
  const existingPaths = [...(feature.originalRepos ?? []), ...(feature.repos ?? [])];
  const existingKeys = new Set<string>();
  const existingNames = new Set<string>();

  for (const p of existingPaths) {
    existingNames.add(path.basename(p).toLowerCase());
    existingKeys.add(pathIdentityKey(await canonicalizePath(p)));
  }

  const eligible: T[] = [];
  for (const repo of scanned) {
    if (existingNames.has(path.basename(repo.path).toLowerCase())) continue;
    const key = pathIdentityKey(await canonicalizePath(repo.path));
    if (existingKeys.has(key)) continue;
    eligible.push(repo);
  }
  return eligible;
}

/**
 * Executes the add-repo command.
 *
 * @param repoPathArg - Optional repository name (matched in devDir) or path to add.
 * @param workspaceArg - Optional workspace path or name.
 */
export async function addRepoCommand(
  repoPathArg?: string,
  workspaceArg?: string,
  options: { tty?: TtyStreams } = {},
): Promise<void> {
  console.log(chalk.bold.cyan(`\n➕ ${BRAND_NAME} — Adding Repository to Workspace\n`));

  const config = await loadConfig();

  // 1. Resolve workspace
  let workspacePath: string | null = null;
  let workspaceName = '';

  if (workspaceArg) {
    const resolvedPath = path.isAbsolute(workspaceArg)
      ? workspaceArg
      : path.resolve(config.workspacesDir, workspaceArg);

    try {
      const manifest = await loadFeatureConfig(resolvedPath);
      if (manifest) {
        workspacePath = resolvedPath;
        workspaceName = manifest.branchName;
      }
    } catch {}

    if (!workspacePath) {
      const directPath = path.join(config.workspacesDir, workspaceArg);
      const manifest = await loadFeatureConfig(directPath);
      if (manifest) {
        workspacePath = directPath;
        workspaceName = manifest.branchName;
      } else {
        console.error(chalk.red(`✖ Invalid workspace: No ${PRIMARY_MANIFEST_FILE} found at ${workspaceArg}`));
        process.exitCode = 1;
        return;
      }
    }
  } else {
    const cwdFeature = await loadFeatureConfig(process.cwd());
    if (cwdFeature) {
      workspacePath = cwdFeature.workspacePath;
      workspaceName = cwdFeature.branchName;
    } else {
      assertInteractiveTty(ADD_REPO_NON_INTERACTIVE_HINT, options.tty);
      const workspaces = await listWorkspaces(config.workspacesDir);
      if (workspaces.length === 0) {
        console.log(chalk.yellow('No workspaces found.\n'));
        process.exitCode = 1;
        return;
      }

      const selected = await search({
        message: 'Search and select a workspace to add a repository to:',
        source: async (input) => {
          const query = (input || '').toLowerCase();
          const filtered = workspaces.filter(
            (ws) =>
              ws.branchName.toLowerCase().includes(query) ||
              ws.workspacePath.toLowerCase().includes(query),
          );
          return filtered.map((ws) => ({
            name: `${ws.branchName} ${chalk.dim(`(${ws.repos.length} repos)`)}`,
            value: ws,
          }));
        },
      });

      workspacePath = selected.workspacePath;
      workspaceName = selected.branchName;
    }
  }

  if (!workspacePath) return;

  const feature = await loadFeatureConfig(workspacePath);
  if (!feature) {
    console.error(chalk.red('✖ Failed to load workspace configuration.'));
    process.exitCode = 1;
    return;
  }

  // 2. Resolve repository to add
  let repoPathToAdd = '';

  if (repoPathArg) {
    try {
      const resolved = await resolveRepoSpec(repoPathArg, {
        devDir: config.devDir,
        scanDepth: config.scanDepth,
      });
      repoPathToAdd = resolved.path;
    } catch (error) {
      console.error(chalk.red(`✖ ${error instanceof Error ? error.message : String(error)}`));
      process.exitCode = 1;
      return;
    }
  } else {
    assertInteractiveTty(ADD_REPO_NON_INTERACTIVE_HINT, options.tty);
    const scanSpinner = ora('Scanning for projects...').start();
    let repos: RepoInfo[] = [];
    try {
      repos = await scanForRepos(config.devDir, config.scanDepth);
      scanSpinner.succeed(`Found ${chalk.bold(repos.length)} projects in ${config.devDir}`);
    } catch (error) {
      scanSpinner.fail('Failed to scan for projects');
      console.error(error);
      process.exitCode = 1;
      return;
    }

    const availableRepos = await filterEligibleRepos(repos, feature);

    if (availableRepos.length === 0) {
      console.log(chalk.yellow('All scanned repositories are already in the workspace.\n'));
      return;
    }

    repoPathToAdd = await search({
      message: 'Search and select a repository to add:',
      source: async (input) => {
        const query = (input || '').toLowerCase();
        const filtered = availableRepos.filter(
          (r) =>
            r.name.toLowerCase().includes(query) ||
            r.path.toLowerCase().includes(query),
        );
        return filtered.map((r) => ({
          name: `${r.name} ${chalk.dim(`(${r.path})`)}`,
          value: r.path,
        }));
      },
    });
  }

  const repoName = path.basename(repoPathToAdd);
  const spinner = ora(`Adding ${repoName} to workspace ${workspaceName}...`).start();

  try {
    await addRepoToWorkspace(workspacePath, repoPathToAdd);
    spinner.succeed(`Successfully added ${chalk.bold(repoName)} to workspace ${chalk.bold(workspaceName)}`);
    console.log(
      chalk.dim(
        isInPlace(feature)
          ? '  - Registered repository (read-only reference until isolated)'
          : '  - Checked out git worktree',
      ),
    );
    console.log(chalk.dim(`  - Updated ${PRIMARY_MANIFEST_FILE} and workspace files`));
    console.log(chalk.dim('  - Re-analyzed workspace codebases'));
    console.log(chalk.dim('  - Regenerated LLM instruction context files'));
    console.log();
  } catch (error) {
    spinner.fail(`Failed to add repository: ${error instanceof Error ? error.message : String(error)}`);
    console.log();
    process.exitCode = 1;
  }
}
