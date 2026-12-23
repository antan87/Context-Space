import { movePlanToFile } from '../core/plan-file-store.js';
import { generateWorkspaceTools } from '../core/workspace-tools.js';
import chalk from 'chalk';
import path from 'node:path';
import type { WorkspaceContext } from '../types.js';
import { HARNESSES, isHarnessId, type InstructionHarnessId } from '../harnesses/registry.js';
import { generateClaudeConfig } from './claude.js';
import { generateCopilotConfig } from './copilot.js';
import { generateCursorConfig } from './cursor.js';
import { buildContextContent } from './base.js';
import { ensureWorkGuidance, WORK_ASSIGNMENT_FILE } from '../core/work-guidance.js';
import { generateSkills } from './skills-generator.js';
import { syncWorkspaceWorktreeSkills } from '../core/worktree-skills.js';
import { resolveResourceLockPath } from '../resources/materializer.js';
import { deleteWorkspaceFile, readWorkspaceFile, writeWorkspaceFile, workspaceFileExists } from '../core/storage.js';
import {
  captureGenerationSnapshot,
  GENERATED_SNAPSHOT_HEADER,
  RETIRED_OUTPUTS,
  writeGenerationLock,
} from '../core/generation-lock.js';
import { commitWorkspaceArtifacts } from '../core/workspace-git.js';
import { getActiveStorageProvider } from '../core/adapters/registry.js';
import { readKnowledgeLessons, type KnowledgeLesson } from '../core/knowledge.js';

import { PRIMARY_KNOWLEDGE_FILE, CLI_NAME } from '../utils/constants.js';

/**
 * The generator of each harness that needs its own instruction file (`instructions` in the registry);
 * the file it writes is `HARNESSES[id].instructions.outputFile`. The others read the canonical AGENTS.md.
 * A harness with an instruction file and no generator here, or the reverse, does not compile.
 */
const GENERATORS: Record<InstructionHarnessId, (ctx: WorkspaceContext, workspacePath: string) => Promise<void>> = {
  claude: generateClaudeConfig,
  copilot: generateCopilotConfig,
  cursor: generateCursorConfig,
};

function buildKnowledgeContent(ctx: WorkspaceContext): string {
  const { feature } = ctx;

  // The four accumulating sections — Project Assumptions, Clarifying Questions,
  // Architecture Decisions, Known Gotchas — are deliberately absent from a fresh
  // file. They used to ship as headings over `_(No X recorded yet.)_`, which two
  // independent evaluating agents both reported as "100% unfilled template
  // placeholders, zero actual content" while this file is linked from the
  // generated context. `insertUnderHeading` appends a missing section at
  // end-of-file (see core/knowledge.ts), so `ctxspace knowledge add` creates
  // each one the moment it has something to put there.
  return `# Workspace Knowledge — ${feature.id}

> Accumulated decisions and gotchas for this feature. Append with
> \`${CLI_NAME} knowledge add -t decision|gotcha --title "..." -m "..."\`, or append directly
> under the relevant section as \`### <YYYY-MM-DD> — <Title>\` followed by one rule and its reason.
>
> Prefer facts that cannot be recovered from the code or git history:
> environment quirks, contradictions in a spec, decisions and the reason
> behind them, things that cost you time to discover. Avoid restating
> structure the code already shows.

${feature.description?.trim() ? `## Feature Goal

${feature.description}

` : ''}`;
}

/** Remove only legacy old unchecked template rows; authored progress survives. */
export function removeGeneratedProgressChecklist(content: string, repoNames: string[]): string {
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const generated = new Set(repoNames.map((name) => `- [ ] ${name} — changes implemented and tested`));
  const lines = content.split(/\r?\n/);
  const heading = lines.findIndex((line) => /^##\s+Implementation Progress\s*$/.test(line));
  if (heading < 0) return content;
  let end = lines.length;
  for (let i = heading + 1; i < lines.length; i++) {
    if (/^#{1,2}\s/.test(lines[i]!)) { end = i; break; }
  }
  const body = lines.slice(heading + 1, end).filter((line) => !generated.has(line.trim()));
  if (body.every((line) => !line.trim())) {
    const before = lines.slice(0, heading);
    while (before.at(-1)?.trim() === '') before.pop();
    const after = lines.slice(end);
    while (after[0]?.trim() === '') after.shift();
    return [...before, ...(before.length && after.length ? [''] : []), ...after].join(eol).replace(/\s+$/, '') + eol;
  }
  return [...lines.slice(0, heading + 1), ...body, ...lines.slice(end)].join(eol);
}

/**
 * Builds the base codebase knowledge starter content.
 *
 * Exported so the knowledge engine (`core/knowledge.ts`) can bootstrap a
 * missing base-knowledge file with the same section layout the generators use.
 */
export function buildBaseKnowledgeContent(repoName: string): string {
  return `# Base Codebase Knowledge — ${repoName}

> **This is a persistent cross-session memory file for ${repoName}.**
> AI assistants should read this at the start of each session, and append new architectural learnings, conventions, decisions, and gotchas at the end.
> This file persists across all features and tasks for this repository.

## Architecture & Domain Concepts
<!-- Document major design patterns, domain layers, and system concepts here. -->
- None recorded yet.

## Coding Conventions & Invariants
<!-- Document coding styles, library rules, and invariants that must not be broken. -->
- None recorded yet.

## Discovered Gotchas & Watch-outs
<!-- Document weird behaviors, workarounds, or bugs to avoid repeating them. -->
- None recorded yet.

## Architecture Decisions
<!-- Document key architectural decisions made for this repository over time. -->
- None recorded yet.
`;
}

/** The lessons AGENTS.md lists. A knowledge file that cannot be read leaves the list out; it must not stop generation. */
async function readLessonsQuietly(workspacePath: string): Promise<KnowledgeLesson[]> {
  try {
    return await readKnowledgeLessons(workspacePath);
  } catch {
    return [];
  }
}

/**
 * Generates AI context files for each of the selected assistants.
 *
 * Also generates:
 * - contextspace-knowledge.md — accumulated decisions and gotchas, if absent
 *
 * Every file it writes describes the whole workspace, so there is no per-repo or
 * base-only subset to generate.
 *
 * @param ctx           - The workspace context (feature + repos).
 * @param assistants    - Which AI assistants to generate context files for.
 * @param workspacePath - Absolute path to the workspace root directory.
 */
export async function generateContextFiles(
  ctx: WorkspaceContext,
  assistants: string[],
  workspacePath: string,
  options: { commitArtifacts?: boolean; quiet?: boolean; instructionsOnly?: boolean } = {},
): Promise<void> {
  const log = options.quiet ? () => undefined : console.log;
  const generation = await captureGenerationSnapshot(ctx.repos);
  const lessons = ctx.lessons ?? await readLessonsQuietly(workspacePath);
  const renderCtx: WorkspaceContext = { ...ctx, generation, lessons };
  const generatedOutputs: Array<{
    path: string;
    source: string;
    location: 'workspace' | 'local';
  }> = [];

  const resourceAssistants = assistants.filter(isHarnessId);
  if (!options.instructionsOnly) {
    for (const output of await generateWorkspaceTools(workspacePath, resourceAssistants)) {
      generatedOutputs.push({ path: output, source: 'workspace tool access', location: 'local' });
    }
  }

  const canonical = `${GENERATED_SNAPSHOT_HEADER}\n\n${await buildContextContent(renderCtx, workspacePath)}`;
  await writeWorkspaceFile(workspacePath, ctx.feature.id, 'AGENTS.md', canonical);
  generatedOutputs.push({ path: 'AGENTS.md', source: 'workspace snapshot', location: 'workspace' });

  if (!options.instructionsOnly) {
    try {
      // Generate contextspace-knowledge.md if it does not exist
      const knowledgeExists = await workspaceFileExists(workspacePath, ctx.feature.id, PRIMARY_KNOWLEDGE_FILE);
      if (!knowledgeExists) {
        const knowledgeContent = buildKnowledgeContent(renderCtx);
        await writeWorkspaceFile(workspacePath, ctx.feature.id, PRIMARY_KNOWLEDGE_FILE, knowledgeContent);
        log(chalk.green('  ✔'), `Generated ${chalk.bold(PRIMARY_KNOWLEDGE_FILE)} (persistent AI memory)`);
      } else {
        const existing = await readWorkspaceFile(workspacePath, ctx.feature.id, PRIMARY_KNOWLEDGE_FILE);
        const migrated = removeGeneratedProgressChecklist(existing, ctx.repos.map((repo) => repo.name));
        if (migrated !== existing) {
          await writeWorkspaceFile(workspacePath, ctx.feature.id, PRIMARY_KNOWLEDGE_FILE, migrated);
          log(chalk.green('  ✔'), 'Removed obsolete generated progress checklist');
        } else {
          log(chalk.gray('  ○'), `${PRIMARY_KNOWLEDGE_FILE} already exists — preserving existing content`);
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        chalk.red('  ✖'),
        `Failed to generate workspace context files: ${message}`,
      );
      throw error;
    }
  }

  // Generate configuration for each selected assistant
  for (const assistant of assistants) {
    if (!Object.hasOwn(GENERATORS, assistant)) continue;
    const { outputFile } = HARNESSES[assistant as InstructionHarnessId].instructions;

    try {
      await GENERATORS[assistant as InstructionHarnessId](renderCtx, workspacePath);
      generatedOutputs.push({ path: outputFile, source: 'AGENTS.md', location: 'workspace' });
      log(
        chalk.green('  ✔'),
        `Generated ${chalk.bold(outputFile)} for ${assistant}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        chalk.red('  ✖'),
        `Failed to generate ${outputFile} for ${assistant}: ${message}`,
      );
      throw error;
    }
  }

  if (!options.instructionsOnly) {
    // An older plan moves to PLAN.md once. A cutover must leave the archived or restored files alone.
    await movePlanToFile(workspacePath);
    await ensureWorkGuidance(workspacePath);

    // Retired: \`ctxspace flow --assignment\` prints the brief in full.
    await deleteWorkspaceFile(workspacePath, ctx.feature.id, WORK_ASSIGNMENT_FILE);
    // Retired: the app's Docs panel says what each file is for, and AGENTS.md is what the assistants read.
    for (const retired of RETIRED_OUTPUTS) await deleteWorkspaceFile(workspacePath, ctx.feature.id, retired);
  }

  const resourceSelection = 'workspace resource selection';
  const resourceCatalog = 'skill or agent catalog';
  let resourcesRefreshed = false;
  let skippedResourcePaths = new Set<string>();
  try {
    const { managedFiles, skippedPaths } = await generateSkills(renderCtx, resourceAssistants, workspacePath);
    skippedResourcePaths = new Set(skippedPaths);
    const resourceLockPath = await resolveResourceLockPath(workspacePath);
    generatedOutputs.push({ path: path.relative(workspacePath, resourceLockPath).replace(/\\/g, '/'), source: resourceSelection, location: 'local' });
    for (const output of managedFiles ?? []) {
      if (skippedResourcePaths.has(output.path.replaceAll('\\', '/'))) continue;
      generatedOutputs.push({ path: output.path, source: resourceCatalog, location: 'local' });
    }
    resourcesRefreshed = true;
    await syncWorkspaceWorktreeSkills(workspacePath, ctx.feature);
  } finally {
    if (options.instructionsOnly) {
      await writeGenerationLock(workspacePath, generation, generatedOutputs, {
        preserveOutput: (output, relativePath) => skippedResourcePaths.has(relativePath)
          || !resourcesRefreshed
          || (output.source !== resourceSelection && output.source !== resourceCatalog),
      });
    }
  }
  if (options.instructionsOnly) return;

  await writeGenerationLock(workspacePath, generation, generatedOutputs, {
    preserveOutput: (_output, relativePath) => skippedResourcePaths.has(relativePath),
  });
  if (options.commitArtifacts !== false && getActiveStorageProvider().meta.name === 'local') {
    await commitWorkspaceArtifacts(workspacePath, `chore(${CLI_NAME}): refresh workspace artifacts`);
  }
}

// Re-export individual generators for direct use
export { generateClaudeConfig } from './claude.js';
export { generateAntigravityConfig } from './antigravity.js';
export { generateCodexConfig } from './codex.js';
export { generateCopilotConfig } from './copilot.js';
export { generateCursorConfig } from './cursor.js';
export { buildContextContent } from './base.js';
