/**
 * @module commands/note-cli
 * The words and options of `ctxspace note`. The CLI loads this on every start; `note.ts` is loaded when a note is written or listed.
 */

import { Command, CommanderError } from 'commander';
import type { NoteAddOptions, NoteListOptions } from './note.js';
import { lazy } from '../utils/lazy.js';

const noteAddCommand = lazy(() => import('./note.js'), 'noteAddCommand');
const noteListCommand = lazy(() => import('./note.js'), 'noteListCommand');

const NOTE_EXAMPLES = [
  'Examples:',
  '  ctxspace note HEAD "Keep both imports"',
  '  ctxspace note HEAD -- "--force-push happened" --repo Other',
  '  ctxspace note HEAD --text "--force-push happened" --repo Other',
  '  echo "--force-push happened" | ctxspace note HEAD - --repo Other',
  '  ctxspace note list HEAD --repo Other',
].join('\n');

function addNoteOptions(cmd: Command): Command {
  return cmd
    .option('--repo <name>', 'Repository name when a commit ref is ambiguous across repos')
    .option('--title <title>', 'Explicit note title')
    .option('--text <text>', 'Note text (use when text starts with -, or pass - for stdin)')
    .option('--harness <name>', 'AI tool name (defaults to CTXSPACE_HARNESS or ai)')
    .option('--request-id <id>', 'For a moved workspace, reuse this id when retrying the same note')
    .option('-w, --workspace <name>', 'Workspace name, id, or path')
    .option('--json', 'Output JSON');
}

function parseTrailingNoteOptions(noteCmd: Command, extra: string[]): NoteAddOptions {
  const parser = addNoteOptions(new Command(noteCmd.name()))
    .exitOverride()
    .allowExcessArguments(false)
    .configureOutput({ writeOut: () => {}, writeErr: () => {} });

  try {
    parser.parse(extra, { from: 'user' });
  } catch (error) {
    if (error instanceof CommanderError) {
      noteCmd.error(error.message, { exitCode: error.exitCode, code: error.code });
    }
    throw error;
  }

  if (parser.args.length > 0) {
    noteCmd.error(
      `error: too many arguments for 'note'. Expected 2 arguments but got ${2 + parser.args.length}.`,
      { code: 'commander.excessArguments' },
    );
  }
  return parser.opts<NoteAddOptions>();
}

export function registerNoteCommand(program: Command, io: { stdin?: NodeJS.ReadableStream } = {}): void {
  const noteCmd = addNoteOptions(
    program
      .command('note')
      .description('Leave a note on a commit, or list commit notes')
      .argument('[commit]', 'Commit hash (>=7 chars) or git reference (HEAD, HEAD~1, origin/...)')
      .argument('[text]', 'Note text (use - to read from stdin, or -- before text starting with -)')
      .allowExcessArguments(true)
      .addHelpText('after', `\n${NOTE_EXAMPLES}\n`),
  ).action(async (commit: string | undefined, text: string | undefined, opts: NoteAddOptions, cmd: Command) => {
    const extra = cmd.args.slice(2);
    const trailingOpts = extra.length > 0 ? parseTrailingNoteOptions(noteCmd, extra) : {};
    const merged: NoteAddOptions = {
      ...opts,
      ...trailingOpts,
      ...(io.stdin ? { stdin: io.stdin } : {}),
    };

    if (text !== undefined && merged.text !== undefined) {
      noteCmd.error('error: pass note text either as <text> or with --text, not both.');
    }

    const resolvedText = merged.text ?? text;
    if (!commit || resolvedText === undefined) {
      if (merged.json) {
        console.log(JSON.stringify({ error: 'Usage: ctxspace note <commit> "<text>" or ctxspace note list [<commit>]' }));
      } else {
        noteCmd.outputHelp();
      }
      process.exitCode = 1;
      return;
    }
    await noteAddCommand(commit, resolvedText, merged);
  });

  noteCmd
    .command('list [commit]')
    .description('List commit notes, newest first (optionally filtered to one commit)')
    .allowExcessArguments(false)
    .option('--repo <name>', 'Filter to one repository')
    .option('-w, --workspace <name>', 'Workspace name, id, or path')
    .option('--json', 'Output JSON')
    .action(async (commit: string | undefined, opts: NoteListOptions, cmd: Command) => {
      const parentOpts = cmd.parent?.opts() as NoteListOptions | undefined;
      await noteListCommand(commit, {
        repo: opts.repo ?? parentOpts?.repo,
        workspace: opts.workspace ?? parentOpts?.workspace,
        json: Boolean(opts.json || parentOpts?.json),
      });
    });
}
