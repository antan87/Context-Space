/**
 * @module commands/note
 * Attach AI notes to commits and list them for a commit or workspace. The words and options are declared in `note-cli.ts`.
 */

import chalk from 'chalk';

import { assertWorkspaceWriteLocation, resolveWorkspaceQuiet } from '../core/workspace/resolve-workspace.js';
import { callingHarness } from '../harnesses/registry.js';
import { addCommitNote, listCommitNotes, type CommitNote } from '../core/board/commit-notes.js';

export interface NoteAddOptions {
  repo?: string;
  title?: string;
  text?: string;
  workspace?: string;
  harness?: string;
  requestId?: string;
  json?: boolean;
  stdin?: NodeJS.ReadableStream;
}

export interface NoteListOptions {
  repo?: string;
  workspace?: string;
  json?: boolean;
}

function resolveHarnessActor(explicit?: string, env: NodeJS.ProcessEnv = process.env): string {
  const candidate = explicit?.trim()
    || env.CTXSPACE_HARNESS?.trim()
    || callingHarness(env);
  return candidate || 'ai';
}

async function readTextFromStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function formatCommitNotesList(notes: CommitNote[], commitFilter?: string, repoFilter?: string): string {
  if (notes.length === 0) {
    const repo = repoFilter?.trim();
    if (commitFilter) {
      return repo
        ? `No commit notes found for ${commitFilter} in ${repo}.`
        : `No commit notes found for ${commitFilter}.`;
    }
    return repo
      ? `No notes on commits in ${repo}.`
      : 'No commit notes in this workspace.';
  }

  return notes.map((note) => {
    const header = `${note.shortSha} (${note.repo}) · ${note.by} · ${note.at}`;
    const titleLine = `  ${note.title}`;
    const body = note.body.trim();
    if (!body || body === note.title.trim()) {
      return `${header}\n${titleLine}`;
    }
    const bodyLines = note.body
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => `    ${line}`)
      .join('\n');
    return `${header}\n${titleLine}\n${bodyLines}`;
  }).join('\n\n');
}

export async function noteAddCommand(
  commit: string,
  text: string,
  options: NoteAddOptions = {},
): Promise<boolean> {
  const workspacePath = await resolveWorkspaceQuiet(options.workspace);
  if (!workspacePath) {
    process.exitCode = 1;
    return false;
  }

  try {
    if (!options.workspace) await assertWorkspaceWriteLocation(workspacePath);
    const resolvedText = text === '-' ? await readTextFromStdin(options.stdin) : text;
    const result = await addCommitNote(workspacePath, {
      commit,
      text: resolvedText,
      repo: options.repo,
      title: options.title,
      by: resolveHarnessActor(options.harness),
      requestId: options.requestId,
      cwd: process.cwd(),
    });

    if (options.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `${chalk.green('✓')} Noted ${chalk.bold(result.note.shortSha)} (${result.note.repo}) [${result.note.by}]: ${result.note.title}${result.requestId ? `\nRequest ID: ${result.requestId}` : ''}`,
      );
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      console.log(JSON.stringify({ error: message }));
    } else {
      console.error(chalk.red(`✖ ${message}`));
    }
    process.exitCode = 1;
    return false;
  }
}

export async function noteListCommand(
  commit?: string,
  options: NoteListOptions = {},
): Promise<boolean> {
  const workspacePath = await resolveWorkspaceQuiet(options.workspace);
  if (!workspacePath) {
    process.exitCode = 1;
    return false;
  }

  try {
    const notes = await listCommitNotes(workspacePath, {
      commit,
      repo: options.repo,
      cwd: process.cwd(),
    });

    if (options.json) {
      console.log(JSON.stringify({ notes }, null, 2));
    } else {
      console.log(formatCommitNotesList(notes, commit, options.repo));
    }
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (options.json) {
      console.log(JSON.stringify({ error: message }));
    } else {
      console.error(chalk.red(`✖ ${message}`));
    }
    process.exitCode = 1;
    return false;
  }
}
