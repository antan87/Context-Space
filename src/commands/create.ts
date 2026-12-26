/**
 * @module commands/create
 * The main "create workspace" command — the core NexusFlow workflow.
 * Supports both interactive guided setup and fully non-interactive flag-driven creation,
 * including repo-less workspaces (plan, knowledge, documents, and chat only).
 */

import chalk from 'chalk';
import ora from 'ora';
import path from 'node:path';
import { execa } from 'execa';

import { confirm, input, select } from '@inquirer/prompts';

import { loadConfig } from '../core/workspace/config.js';
import { scanForRepos } from '../core/workspace/scanner.js';
import { resolveRepoInfos } from '../core/workspace/workspace.js';
import { assertSafeWorkspaceTarget, createWorkspace, WorkspaceTargetConflictError } from '../workspaces/create.js';
import { generateContextFiles } from '../generators/index.js';
import { analyzeAllRepos } from '../analyzers/index.js';
import { detectAIAssistants } from '../harnesses/detect-ai.js';
import { withCleanPathEnv } from '../harnesses/cliAvailability.js';
import { detectEditors } from '../utils/detect-editors.js';
import { openInEditor } from '../harnesses/open-editor.js';
import { debugLog } from '../utils/debug.js';
import { getSessionCwd } from '../utils/feature.js';
import { checkReposFreshness, fastForwardRepos, type RepoFreshness } from '../utils/repo-freshness.js';
import {
  promptBranchName,
  promptDescription,
  promptSelectRepos,
  promptSelectAI,
  promptSelectEditor,
  promptSelectStrategy,
  promptNewStrategy,
  promptNewProjectName,
  promptRepoBranches,
  promptSelectSkills,
} from './prompts.js';
import { createNewRepo } from '../core/workspace/new-repo.js';
import { loadProjects } from '../core/workspace/projects.js';
import { getAllSkills, saveWorkspaceSkillsConfig } from '../resources/skills-catalog.js';
import type { AIAssistant, Feature, Project, RepoInfo, RepoSelection, WorkspaceContext, WorkspaceMode } from '../types.js';
import { suggestWorkflow } from '../utils/workflow-advisor.js';
import { getWorkflowTemplates, saveWorkflowTemplate } from '../utils/workflows.js';
import { BRAND_NAME, CLI_NAME } from '../utils/constants.js';
import { offerBackupRemote } from './backup-offer.js';
import { groupFolderNote } from '../utils/workspace-folders.js';
import { assertInteractiveTty, type TtyStreams } from '../utils/interactive-tty.js';
import { resolveAndDedupeRepoSpecs, validateAndDedupeRepoPaths } from '../core/workspace/repo-resolver.js';
import { validateWorkspaceId } from '../utils/git.js';
import { defaultWorkspaceHarnesses, HARNESS_IDS } from '../harnesses/registry.js';

const CREATE_NON_INTERACTIVE_HINT = `${CLI_NAME} create --branch <name> [--repos <a,b> | --project <id>] [--mode worktree|in-place] [--description "..."] --yes`;

/**
 * Executes the "create workspace" flow (interactive or non-interactive):
 * 1. Pick a registered project, ad-hoc repos, or start with no repos
 * 2. Pick a work mode (isolated worktree vs in-place)
 * 3. Branch / workspace name & description
 * 4. Assistant, strategy, and skills selection
 * 5. Create the workspace (worktrees only in worktree mode when repos are included)
 * 6. Generate AI context files
 * 7. Optionally open in editor / start assistant session (skipped with --no-open or --yes)
 */
export interface CreateCommandOptions {
  quick?: boolean;
  flow?: 'quick-fix' | 'feature' | 'epic';
  mode?: WorkspaceMode;
  project?: string;
  repos?: string[] | string;
  branch?: string;
  description?: string;
  assistants?: string[] | string;
  strategy?: string;
  skills?: string[] | string;
  tag?: string[] | string;
  org?: string;
  yes?: boolean;
  /** Commander sets `open: false` when `--no-open` is passed. */
  open?: boolean;
  /** Test seam for TTY detection; defaults to process.stdin / process.stdout. */
  tty?: TtyStreams;
}

/** Splits space-separated and comma-separated CLI list flags into deduplicated non-empty items. */
export function parseListOption(raw: string[] | string | undefined, options: { preserveAbsolute?: boolean } = {}): string[] {
  if (raw === undefined) return [];
  const items = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    const rawStr = String(item);
    if (options.preserveAbsolute && path.isAbsolute(rawStr) && !rawStr.includes(',')) {
      if (rawStr.trim() && !seen.has(rawStr)) {
        seen.add(rawStr);
        out.push(rawStr);
      }
      continue;
    }
    for (const part of rawStr.split(',')) {
      const value = options.preserveAbsolute && path.isAbsolute(part) ? part : part.trim();
      if (!value.trim() || seen.has(value)) continue;
      seen.add(value);
      out.push(value);
    }
  }
  return out;
}

export async function createCommand(options: CreateCommandOptions = {}): Promise<void> {
  if (options.flow && !['quick-fix', 'feature', 'epic'].includes(options.flow)) {
    throw new Error('Flow must be quick-fix, feature, or epic.');
  }
  if (options.quick && options.flow && options.flow !== 'quick-fix') {
    throw new Error(`Cannot combine --quick with --flow ${options.flow}. Pass either --quick or --flow <preset>.`);
  }
  if (options.mode !== undefined && options.mode !== 'worktree' && options.mode !== 'in-place') {
    throw new Error('Mode must be worktree or in-place.');
  }
  if (options.project !== undefined && options.repos !== undefined) {
    throw new Error('Pass either --project or --repos, not both.');
  }

  const nonInteractive = Boolean(options.yes);
  const noOpen = options.open === false || nonInteractive;
  const requireTty = () => assertInteractiveTty(CREATE_NON_INTERACTIVE_HINT, options.tty);

  if (nonInteractive && !options.branch?.trim()) {
    throw new Error(
      `--branch <name> is required with --yes (non-interactive mode). Example:\n  ${CREATE_NON_INTERACTIVE_HINT}`,
    );
  }
  if (!nonInteractive) {
    // Enforce interactive terminal requirements upfront before scanning, fetching, or writing anything.
    requireTty();
  }

  // Validate explicit assistant IDs upfront before creating anything.
  const knownAssistants = new Set<string>(HARNESS_IDS);
  let explicitAssistants: AIAssistant[] | undefined;
  if (options.assistants !== undefined) {
    const parsed = parseListOption(options.assistants).map((a) => a.toLowerCase());
    if (parsed.length === 1 && parsed[0] === 'none') {
      explicitAssistants = [];
    } else if (parsed.length === 0) {
      throw new Error(`--assistants cannot be empty (pass "none" for no assistants, or choose from: ${HARNESS_IDS.join(', ')}).`);
    } else {
      const unknown = parsed.filter((a) => !knownAssistants.has(a));
      if (unknown.length > 0) {
        throw new Error(`Unknown assistant(s): ${unknown.join(', ')}. Available: ${HARNESS_IDS.join(', ')}.`);
      }
      explicitAssistants = parsed as AIAssistant[];
    }
  }

  console.log(
    chalk.bold.cyan(`\n🚀 ${BRAND_NAME} — Start Work\n`),
  );

  const config = await loadConfig();
  const isQuick = Boolean(options.quick || options.flow === 'quick-fix');
  const isEpic = options.flow === 'epic';

  // ── 0. Project selection (when a registry exists) ───────────────────
  const projects = await loadProjects({ quiet: true });
  let project: Project | null = null;
  if (options.project !== undefined) {
    const wanted = options.project.trim();
    if (!wanted) {
      throw new Error('--project cannot be empty.');
    }
    const matched = projects.find(
      (p) => p.id === wanted || p.name.toLowerCase() === wanted.toLowerCase(),
    );
    if (!matched) {
      const available = projects.length > 0
        ? ` Available: ${projects.map((p) => p.id).join(', ')}.`
        : ' No projects are registered yet.';
      throw new Error(`Project "${wanted}" not found.${available}`);
    }
    project = matched;
  } else if (options.repos === undefined && !nonInteractive && projects.length > 0) {
    requireTty();
    const choice = await select({
      message: 'Start from a project?',
      choices: [
        ...projects.map((p) => ({
          name: `${p.name} ${chalk.dim(`(${p.repos.map((r) => path.basename(r.path)).join(', ')})`)}`,
          value: p.id,
        })),
        { name: 'Ad-hoc — pick repos manually (or start with none)', value: '' },
      ],
    });
    project = choice ? projects.find((p) => p.id === choice) ?? null : null;
  }

  // ── 1. Work mode ─────────────────────────────────────────────────────
  let mode: WorkspaceMode;
  if (options.mode) {
    mode = options.mode;
  } else if (isQuick) {
    mode = 'in-place';
  } else if (isEpic) {
    mode = 'worktree';
  } else if (nonInteractive) {
    mode = 'worktree';
  } else {
    requireTty();
    mode = await select({
      message: 'How do you want to work?',
      choices: [
        {
          name: 'In-place — directly in the source repos (fastest start; ideal for bug fixes and quick tweaks)',
          value: 'in-place' as WorkspaceMode,
        },
        {
          name: 'Isolated worktrees — a feature branch and worktree per repo (ideal for isolated features & epics)',
          value: 'worktree' as WorkspaceMode,
        },
      ],
    });
  }
  const inPlace = mode === 'in-place';

  // ── 2. Identity: feature branch, or a plain name for in-place ───────
  let branchName = '';
  let workspaceId = '';
  if (options.branch !== undefined) {
    const validated = validateWorkspaceId(options.branch, mode);
    workspaceId = validated.workspaceId;
    branchName = validated.branchName;
  } else if (inPlace) {
    requireTty();
    const workspaceName = await input({
      message: 'Workspace name:',
      validate: (value) => {
        try {
          validateWorkspaceId(value, 'in-place');
          return true;
        } catch (error) {
          return error instanceof Error ? error.message : 'Invalid workspace name';
        }
      },
    });
    const validated = validateWorkspaceId(workspaceName, 'in-place');
    workspaceId = validated.workspaceId;
    branchName = validated.branchName; // populated for display/back-compat; no branch is created
  } else {
    requireTty();
    const rawBranch = await promptBranchName();
    const validated = validateWorkspaceId(rawBranch, 'worktree');
    branchName = validated.branchName;
    workspaceId = validated.workspaceId;
  }

  const workspacePath = await assertSafeWorkspaceTarget(
    config.workspacesDir,
    path.resolve(config.workspacesDir, workspaceId),
  );

  // ── 2.1. Feature description ─────────────────────────────────────────
  let description: string;
  if (options.description !== undefined) {
    description = options.description.trim();
  } else if (isQuick) {
    description = 'Quick bug fix or tweak';
  } else if (nonInteractive) {
    description = '';
  } else {
    requireTty();
    description = await promptDescription();
  }

  // ── 3-4. Repos: from --project, --repos, repo-less, or interactive ───
  let selectedRepos: RepoSelection[];
  if (project) {
    // Re-resolve at create time: the registry's defaultBranch is a snapshot
    // from `project add` and may have gone stale (repo moved, default branch
    // renamed) — basing a new feature branch on it would be silently wrong.
    const projectSpinner = ora(`Validating repositories of ${project.name}...`).start();
    try {
      const validatedPaths = await validateAndDedupeRepoPaths(project.repos.map((r) => r.path));
      selectedRepos = await resolveRepoInfos(validatedPaths);
      projectSpinner.succeed(`Repos from ${project.name}: ${selectedRepos.map((r) => r.name).join(', ')}`);
    } catch (error) {
      projectSpinner.fail(
        `A repository of project "${project.name}" is missing or not a git repo — fix it with "${CLI_NAME} project add/remove".`,
      );
      throw error;
    }
  } else if (options.repos !== undefined) {
    const rawSpecs = parseListOption(options.repos, { preserveAbsolute: true });
    if (rawSpecs.length === 0 || (rawSpecs.length === 1 && rawSpecs[0]!.toLowerCase() === 'none')) {
      selectedRepos = [];
    } else {
      const { paths: resolvedPaths } = await resolveAndDedupeRepoSpecs(rawSpecs, {
        devDir: config.devDir,
        scanDepth: config.scanDepth,
      });
      const repoSpinner = ora(`Validating ${resolvedPaths.length} repository(ies)...`).start();
      try {
        selectedRepos = await resolveRepoInfos(resolvedPaths);
        repoSpinner.succeed(`Repos: ${selectedRepos.map((r) => r.name).join(', ')}`);
      } catch (error) {
        repoSpinner.fail('One or more repositories could not be validated as git repositories.');
        throw error;
      }
    }
  } else if (nonInteractive) {
    selectedRepos = [];
  } else {
    const spinner = ora('Scanning for projects...').start();

    let repos: RepoInfo[];
    try {
      repos = await scanForRepos(config.devDir, config.scanDepth);
      if (repos.length > 0) {
        spinner.succeed(`Found ${chalk.bold(repos.length)} projects in ${config.devDir}`);
      } else {
        spinner.info(`No git projects found in ${config.devDir} — you can start with no repos and add them later with "${CLI_NAME} add-repo".`);
      }
    } catch (error) {
      spinner.fail('Failed to scan for projects');
      throw error;
    }

    requireTty();
    selectedRepos = repos.length > 0 ? await promptSelectRepos(repos) : [];

    // ── 4.1. Optionally scaffold brand-new projects ─────────────────────
    while (
      await confirm({
        message: '➕ Create a brand-new project to include in this workspace?',
        default: false,
      })
    ) {
      const projectName = await promptNewProjectName(config.devDir);
      const newRepoSpinner = ora(`Creating new project ${projectName}...`).start();
      try {
        const newRepo = await createNewRepo(config.devDir, projectName);
        selectedRepos.push(newRepo);
        newRepoSpinner.succeed(`Created ${chalk.bold(newRepo.name)} at ${newRepo.path}`);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        newRepoSpinner.fail(`Could not create project: ${message}`);
      }
    }

    if (selectedRepos.length > 0) {
      const validatedPaths = await validateAndDedupeRepoPaths(selectedRepos.map((r) => r.path));
      selectedRepos = await resolveRepoInfos(validatedPaths);
      console.log(
        chalk.dim(`  Selected: ${selectedRepos.map((r) => r.name).join(', ')}`),
      );
    } else {
      console.log(
        chalk.dim(`  Starting with no repositories — add one later with "${CLI_NAME} add-repo <name-or-path>".`),
      );
    }
  }

  // ── 4.2. Optionally use existing branches per repo (worktree only) ───
  const branchOverrides = (inPlace || selectedRepos.length === 0 || nonInteractive)
    ? new Map<string, string>()
    : (requireTty(), await promptRepoBranches(selectedRepos, branchName));
  for (const repo of selectedRepos) {
    const override = branchOverrides.get(repo.name);
    if (override) {
      repo.existingBranch = override;
      console.log(chalk.dim(`  ${repo.name}: using existing branch "${override}"`));
    }
  }

  // ── 4.3. Check base repository freshness against remote tracking ───
  if (selectedRepos.length > 0) {
    const freshnessSpinner = ora('Checking base repository freshness...').start();
    try {
      const reposToCheck = selectedRepos.map((r) => ({
        path: r.path,
        branch: r.existingBranch ?? r.defaultBranch,
      }));
      const freshnessList = await checkReposFreshness(reposToCheck);
      const behindRepos = freshnessList.filter((f) => f.status === 'behind');
      // A failed fetch leaves the cached tracking ref: matching it is not a fresh check, so it is listed with that qualifier.
      const cachedOnly = (f: RepoFreshness): boolean => f.status === 'up-to-date' && f.error !== undefined;
      const upToDateRepos = freshnessList.filter((f) => f.status === 'up-to-date' && !cachedOnly(f));
      // Every repo that is neither up to date nor behind (behind is listed with its count), with what is true of it.
      const otherRepos = freshnessList.filter((f) => (f.status !== 'up-to-date' && f.status !== 'behind') || cachedOnly(f));
      const printOthers = (): void => {
        for (const item of otherRepos) {
          console.log(chalk.dim(`  • ${item.repoName}: ${freshnessWords(item)}`));
        }
      };

      if (behindRepos.length > 0) {
        freshnessSpinner.warn(
          `Detected ${behindRepos.length} repository(ies) behind remote tracking:`,
        );
        for (const item of behindRepos) {
          console.log(
            chalk.yellow(
              `  • ${item.repoName} (${item.branch}): ${item.behind} commit(s) behind ${item.trackingBranch}`,
            ),
          );
        }
        printOthers();
        if (!nonInteractive) {
          requireTty();
          const shouldUpdate = await confirm({
            message: 'Fast-forward clean base branches to latest remote commits before branching?',
            default: true,
          });
          if (shouldUpdate) {
            const updateSpinner = ora('Fast-forwarding base branches...').start();
            const updateResults = await fastForwardRepos(
              behindRepos.map((r) => ({ path: r.repoPath, branch: r.branch })),
            );
            for (const res of updateResults) {
              if (res.success) {
                console.log(chalk.green(`  ✔ ${res.repoName}: ${res.message}`));
              } else {
                console.log(chalk.yellow(`  ⚠ ${res.repoName}: ${res.message}`));
              }
            }
            updateSpinner.succeed('Base branches updated.');
          }
        }
      } else if (otherRepos.length === 0) {
        freshnessSpinner.succeed('Base branches are up to date with remote tracking.');
      } else if (otherRepos.every((f) => !f.hasRemote) && upToDateRepos.length === 0) {
        freshnessSpinner.info('No remote to compare base branches with:');
        printOthers();
      } else if (upToDateRepos.length === 0) {
        freshnessSpinner.info('No base branch is up to date with remote tracking:');
        printOthers();
      } else {
        freshnessSpinner.info(`Up to date with remote tracking: ${upToDateRepos.map((f) => f.repoName).join(', ')}. Not up to date:`);
        printOthers();
      }
    } catch {
      freshnessSpinner.stop();
    }
  }

  // ── 5. Detect and select AI assistants ──────────────────────────────
  let detectedAI: Awaited<ReturnType<typeof detectAIAssistants>> | null = null;
  const ensureDetectedAI = async () => {
    if (!detectedAI) {
      detectedAI = await detectAIAssistants();
    }
    return detectedAI;
  };
  let selectedAI: AIAssistant[];
  if (explicitAssistants !== undefined) {
    selectedAI = explicitAssistants;
  } else if (isQuick && config.defaultAssistant) {
    selectedAI = [config.defaultAssistant as AIAssistant];
  } else if (nonInteractive) {
    const installed = (await ensureDetectedAI()).filter((a) => a.detected).map((a) => a.name);
    if (installed.length > 0) {
      selectedAI = installed;
    } else if (config.defaultAssistant) {
      selectedAI = [config.defaultAssistant as AIAssistant];
    } else {
      selectedAI = defaultWorkspaceHarnesses() as AIAssistant[];
    }
  } else {
    requireTty();
    selectedAI = await promptSelectAI(await ensureDetectedAI());
  }

  // ── 5.5. Suggest workflow strategy ───────────────────────────────
  const templates = await getWorkflowTemplates();
  let selectedStrategyId = options.strategy?.trim();

  if (!selectedStrategyId) {
    if (isQuick) {
      selectedStrategyId = 'solo-developer';
    } else if (isEpic) {
      selectedStrategyId = 'epic-multi-slice';
    } else if (nonInteractive) {
      selectedStrategyId = 'none';
    } else {
      requireTty();
      selectedStrategyId = await promptSelectStrategy(templates);
    }
  }

  let teamworkInstructions = '';

  if (selectedStrategyId === 'none') {
    teamworkInstructions = '';
  } else if (selectedStrategyId === 'auto') {
    const workflowSpinner = ora('Suggesting teamwork collaboration strategy...').start();
    try {
      const suggestion = await suggestWorkflow(description, selectedRepos);
      teamworkInstructions = suggestion.customInstructions;
      workflowSpinner.succeed(`Auto-selected strategy for ${chalk.bold(suggestion.difficulty)} difficulty task`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      workflowSpinner.fail(`Failed to suggest teamwork strategy (${reason}) — continuing without one`);
      debugLog('workflow-advisor', 'suggestWorkflow', err);
    }
  } else if (selectedStrategyId === 'create_new') {
    if (nonInteractive) {
      throw new Error('--strategy create_new requires interactive input. Pass an existing strategy ID, "auto", or "none".');
    }
    requireTty();
    const { name, content } = await promptNewStrategy();
    try {
      const newTemplate = await saveWorkflowTemplate(name, content);
      teamworkInstructions = newTemplate.content;
      console.log(chalk.green(`  ✔ Saved and selected new strategy: ${chalk.bold(newTemplate.name)}`));
    } catch (err) {
      console.log(chalk.yellow(`  ⚠ Failed to save strategy: ${String(err)}`));
      teamworkInstructions = content;
    }
  } else {
    const selectedTemplate = templates.find((t) => t.id === selectedStrategyId);
    if (selectedTemplate) {
      teamworkInstructions = selectedTemplate.content;
      console.log(chalk.green(`  ✔ Selected strategy: ${chalk.bold(selectedTemplate.name)}`));
    } else if (options.strategy !== undefined) {
      const available = templates.map((t) => t.id);
      const hint = available.length > 0 ? ` Available: ${available.join(', ')}, auto, none.` : ' Use "auto" or "none".';
      throw new Error(`Unknown strategy "${selectedStrategyId}".${hint}`);
    }
  }

  // ── 5.6. Select Agent Skills to deploy ──────────────────────────────
  let selectedSkills: string[] = [];
  let skillsExplicitlyChosen = false;
  if (options.skills !== undefined) {
    const requested = parseListOption(options.skills);
    if (requested.length === 0 || (requested.length === 1 && requested[0]!.toLowerCase() === 'none')) {
      selectedSkills = [];
    } else {
      const catalogSkills = (await getAllSkills()).filter((skill) => !skill.source);
      const validIds = new Set(catalogSkills.map((s) => s.id));
      const unknown = requested.filter((id) => !validIds.has(id));
      if (unknown.length > 0) {
        const available = catalogSkills.map((s) => s.id);
        const hint = available.length > 0 ? ` Available: ${available.join(', ')}.` : ' No selectable skills are installed.';
        throw new Error(`Unknown skill(s): ${unknown.join(', ')}.${hint}`);
      }
      selectedSkills = requested;
    }
    skillsExplicitlyChosen = true;
    if (selectedSkills.length > 0) {
      console.log(chalk.green(`  ✔ Selected ${selectedSkills.length} skill(s) to deploy: ${selectedSkills.join(', ')}`));
    }
  } else if (nonInteractive) {
    selectedSkills = [];
    skillsExplicitlyChosen = !isQuick;
  } else if (!isQuick) {
    requireTty();
    // A skill a harness ships is loaded by that harness everywhere; a workspace never copies it.
    const catalogSkills = (await getAllSkills()).filter((skill) => !skill.source);
    selectedSkills = await promptSelectSkills(catalogSkills);
    skillsExplicitlyChosen = true;
    if (selectedSkills.length > 0) {
      console.log(chalk.green(`  ✔ Selected ${selectedSkills.length} skill(s) to deploy: ${selectedSkills.join(', ')}`));
    }
  }

  // ── 6. Create workspace ─────────────────────────────────────────────
  const explicitTags: string[] = parseListOption(options.tag).map((t) => t.toLowerCase());

  const feature: Feature = {
    id: workspaceId,
    flowType: isQuick ? 'quick' : isEpic ? 'epic' : options.flow === 'feature' ? 'feature' : undefined,
    mode,
    projectId: project?.id,
    branchName,
    description,
    repos: inPlace
      ? selectedRepos.map((r) => r.path)
      : selectedRepos.map((r) => path.join(workspacePath, r.name)),
    originalRepos: selectedRepos.map((r) => r.path),
    repoBranches: branchOverrides.size > 0 ? Object.fromEntries(branchOverrides) : undefined,
    assistants: selectedAI,
    workspacePath,
    createdAt: new Date().toISOString(),
    teamworkInstructions,
    organizationId: options.org || undefined,
    domainPacks: explicitTags.length > 0 ? explicitTags : undefined,
  };

  if (explicitTags.length > 0) {
    console.log(chalk.green(`  ✔ Attached domain tags: ${explicitTags.map((t) => '#' + t).join(', ')}`));
  }

  const wsSpinner = ora(
    selectedRepos.length === 0
      ? 'Creating workspace...'
      : inPlace
        ? 'Registering workspace...'
        : 'Creating workspace with git worktrees...',
  ).start();
  try {
    let databaseNote: string | undefined;
    await createWorkspace(feature, selectedRepos, (repoName, index, total) => {
      wsSpinner.text = `Creating worktrees… ${repoName} is ready (${index + 1}/${total})`;
    }, { workspacesDir: config.workspacesDir, onNote: (note) => { databaseNote = note; } });

    wsSpinner.succeed(`Workspace created at ${chalk.bold(workspacePath)}`);
    if (databaseNote) console.log(chalk.yellow(`  ${databaseNote}`));
  } catch (error) {
    wsSpinner.fail('Failed to create workspace');
    const message = error instanceof Error ? error.message : String(error);
    console.error(chalk.red(`  ${message}`));
    if (!(error instanceof WorkspaceTargetConflictError)) {
      console.log(chalk.dim('  Rolled back the partial workspace.'));
    }
    process.exitCode = 1;
    return;
  }

  // The prompt (or --skills) was answered: save the choice even when it is empty, so the workspace gets
  // only the skills always included, not the default extras from analysis.
  if (skillsExplicitlyChosen) {
    try {
      await saveWorkspaceSkillsConfig(workspacePath, {
        enabledSkills: selectedSkills,
        enabledAgents: [],
        enabledCategories: [],
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log(
        chalk.yellow(
          `\n⚠️  Workspace was created at ${workspacePath}, but saving skills configuration failed (${message}).\n` +
            `   Run "${CLI_NAME} skill" or "${CLI_NAME} refresh" inside the workspace to retry.`,
        ),
      );
    }
  }

  // ── 7-8. Analyze projects & generate context ────────────────────────
  // The worktrees are the product; if analysis/generation fails the workspace
  // is still usable, so keep it and tell the user how to retry rather than
  // exiting with an error. In-place analysis runs on the source repos.
  const workspaceRepos = inPlace
    ? selectedRepos
    : selectedRepos.map((repo) => ({
        ...repo,
        path: path.join(workspacePath, repo.name),
      }));
  try {
    let analysis = new Map();
    if (workspaceRepos.length > 0) {
      console.log(chalk.cyan('\nAnalyzing projects...'));
      analysis = await analyzeAllRepos(workspaceRepos);
    }

    const ctx: WorkspaceContext = { feature, repos: workspaceRepos, analysis };
    console.log(chalk.cyan('\nGenerating AI context files...'));
    await generateContextFiles(ctx, selectedAI, workspacePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(
      chalk.yellow(
        `\n⚠️  Workspace was created and is usable, but context generation failed (${message}).\n` +
          `   Run "${CLI_NAME} refresh" inside the workspace to retry.`,
      ),
    );
  }

  // ── 8. Open in editor ───────────────────────────────────────────────
  if (!noOpen) {
    requireTty();
    const detectedEditors = await detectEditors();
    const editor = await promptSelectEditor(detectedEditors);

    if (editor) {
      const editorSpinner = ora(`Opening in ${editor.name}...`).start();
      try {
        await openInEditor(editor.command, workspacePath);
        editorSpinner.succeed(`Opened in ${editor.name}`);
      } catch {
        editorSpinner.warn(
          `Could not open ${editor.name}. Open manually:\n  ${chalk.dim(`cd "${workspacePath}"`)}`,
        );
      }
    }
  }

  // ── Done ────────────────────────────────────────────────────────────
  console.log(
    chalk.bold.green('\n✅ Workspace ready!\n'),
  );
  console.log(`  ${chalk.dim('Path:')}  ${workspacePath}`);
  const groupNote = groupFolderNote(config.workspacesDir, [workspacePath]);
  if (groupNote) console.log(`  ${chalk.dim(groupNote)}`);
  console.log(
    inPlace
      ? `  ${chalk.dim('Mode:')}   in-place (${selectedRepos.length > 0 ? 'working directly in the source repos' : 'no repos yet'})`
      : `  ${chalk.dim('Branch:')} ${branchName}`,
  );
  console.log(
    selectedRepos.length > 0
      ? `  ${chalk.dim('Repos:')}  ${selectedRepos.map((r) => r.name).join(', ')}`
      : `  ${chalk.dim('Repos:')}  (none yet — add one later with "${CLI_NAME} add-repo <name-or-path>")`,
  );
  console.log(`  ${chalk.dim('AI:')}     ${selectedAI.length > 0 ? selectedAI.join(', ') : '(none)'}`);

  console.log(
    `\n  ${chalk.dim('To navigate:')} cd "${workspacePath}"`,
  );
  console.log();

  // The notes written here live only in this folder's git history, so offer a place to keep them.
  // Quick-fix and non-interactive/no-open runs skip the question.
  await offerBackupRemote(workspacePath, { skip: isQuick || noOpen, tty: options.tty });

  // ── 9. Start AI Assistant Session ───────────────────────────────────
  if (!noOpen && selectedAI.length > 0) {
    const assistant = selectedAI[0];
    const detected = (await ensureDetectedAI()).find((a) => a.name === assistant);
    const label = detected?.displayName ?? assistant;
    // `command` is the single source of truth for a launchable terminal session
    // (see detect-ai.ts). Some assistants are selectable but not launchable this
    // way (e.g. Copilot without its CLI, or Cursor's GUI-only binary).
    const launchCmd = detected?.command;

    if (!launchCmd) {
      console.log(
        chalk.dim(
          `\n  ${label} has no launchable terminal CLI — open the workspace in it manually.`,
        ),
      );
    } else {
      requireTty();
      const confirmStart = await confirm({
        message: `Do you want to start a session with ${label} inside the workspace now?`,
        default: true,
      });

      if (confirmStart) {
        console.log(chalk.cyan(`\n🚀 Starting ${label} session inside workspace...\n`));

        const sessionCwd = getSessionCwd(feature);
        try {
          const launch = detected.launch;
          await execa(launchCmd, launch?.args ?? [], {
            cwd: sessionCwd,
            stdio: 'inherit',
            shell: !launch && process.platform === 'win32',
            ...(launch && { env: withCleanPathEnv(process.env, launch.path), extendEnv: false }),
          });
          console.log(chalk.green(`\n👋 Exited ${label} session.`));
        } catch {
          console.log(
            chalk.yellow(`\n⚠️  Could not start ${label}. Open a terminal in ${sessionCwd} and start it manually.`)
          );
        }
      }
    }
  }
}

/** What is true of a base branch that is neither up to date with its remote nor behind it. */
function freshnessWords(item: RepoFreshness): string {
  if (!item.hasRemote) return 'no remote to compare with (local repository only)';
  const remote = item.remoteName ? `remote ${item.remoteName}` : 'the remote';
  switch (item.status) {
    case 'untracked': return `${remote} has no tracking branch for ${item.branch}`;
    case 'diverged': return `${item.branch} has diverged from ${item.trackingBranch} (${item.ahead} ahead, ${item.behind} behind)`;
    case 'ahead': return `${item.branch} is ${item.ahead} commit(s) ahead of ${item.trackingBranch}`;
    case 'offline': return `could not reach ${remote} to compare ${item.branch}`;
    case 'up-to-date': return `could not reach ${remote}; ${item.branch} matches the last fetched ${item.trackingBranch}`;
    default: return `could not compare ${item.branch} with its remote`;
  }
}
