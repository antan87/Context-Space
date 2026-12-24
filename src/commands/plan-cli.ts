/**
 * @module commands/plan-cli
 * The words and options of `ctxspace plan`. The CLI loads this on every start, so it stays light: what each verb does
 * is in `plan.ts`, which is loaded when a verb runs.
 */

import { Command, Option } from 'commander';
import type { PlanCommandContext, PlanCommonOptions } from './plan.js';
import { PLAN_FILE, PlanFileError } from '../core/plan/plan-file.js';
import { PLAN_OP_SHAPES } from '../core/plan/plan-file-text.js';
import { MARKS_HELP, OP_FIELDS, REF_KEYS } from '../core/workspace-db/ops.js';
import { lazy } from '../utils/lazy.js';

const handlers = () => import('./plan.js');
const planContext = lazy(handlers, 'planContext');
const planShow = lazy(handlers, 'planShow');
const planApply = lazy(handlers, 'planApply');
const planDrafts = lazy(handlers, 'planDrafts');
const planImport = lazy(handlers, 'planImport');
const planDiscard = lazy(handlers, 'planDiscard');
const planSchema = lazy(handlers, 'planSchema');
const planQuery = lazy(handlers, 'planQuery');
const planDone = lazy(handlers, 'planDone');
const planCheck = lazy(handlers, 'planCheck');
const planAnswer = lazy(handlers, 'planAnswer');
const planAdd = lazy(handlers, 'planAdd');
const planNow = lazy(handlers, 'planNow');
const planMigrate = lazy(handlers, 'planMigrate');
const planRestore = lazy(handlers, 'planRestore');
const planLog = lazy(handlers, 'planLog');
const planRetired = lazy(handlers, 'planRetired');

/** Examples in the help, so nobody has to search for how a change is typed. */
export const PLAN_EXAMPLES = [
  'Examples:',
  '  ctxspace plan                                          where the plan stands',
  '  ctxspace plan done "Write the CSV writer"              tick a step',
  '  ctxspace plan done "Reports export to CSV"             run the checkpoint\'s check, and tick it once it passes',
  '  ctxspace plan check "Reports export to CSV"            run the check without ticking',
  '  ctxspace plan add "Add the Export button" --under "Reports export to CSV"',
  '  ctxspace plan decide "Export archived reports?" --under "Reports export to CSV" --suggest "Yes" --suggest "No" --if-no-answer "No"',
  '  ctxspace plan answer "Export archived reports?" "Yes, all of them"',
  '  ctxspace plan now "Write the CSV writer"              say which step you are working on, so the board shows it',
  '  ctxspace plan now --clear                              say nobody is working on a particular step',
  '  ctxspace plan log                                      what changed lately, and who changed it',
  '  ctxspace plan migrate --dry-run                        rehearse the move to the workspace database; changes nothing',
  '  ctxspace plan migrate                                  move this workspace to its database (the old files go to an archive)',
  '  ctxspace plan migrate --status                         moved or not, when, the archive, and anything that needs doing',
  '  ctxspace plan restore .contextspace/archive/pre-db-…   undo the move: the old files come back byte for byte',
  '',
  '  ctxspace plan apply --file ops.json                   apply an atomic JSON batch on a moved workspace',
  '  ctxspace plan drafts                                  list pending edits to the exported plan',
  '  ctxspace plan import [digest]                         preview an edit before importing it',
  '  ctxspace plan discard <digest>                        discard an edit and keep its original bytes',
  '',
  `A moved workspace uses ids and ctxspace plan apply. A file-based workspace uses ${PLAN_FILE}.`,
].join('\n');

/** The older verbs, kept so an AI with older instructions learns what to do instead. */
const RETIRED = ['start', 'drop', 'later', 'block', 'reopen', 'edit', 'accept', 'reject'] as const;

function textOf(...candidates: Array<string | string[] | undefined>): string {
  for (const candidate of candidates) {
    const text = Array.isArray(candidate) ? candidate.join(' ') : candidate;
    if (text?.trim()) return text;
  }
  return '';
}

function collect(value: string, previous: string[] = []): string[] {
  return [...previous, value];
}

/**
 * Adds `ctxspace plan` and its verbs to the CLI. `fail` reports an error the way every other command does; with
 * --json the error is printed as JSON and the exit code is still 1.
 */
export function registerPlanCommand(program: Command, fail: (error: unknown) => Promise<void> | void): void {
  const common = (command: Command) => command
    .option('-w, --workspace <path>', 'Workspace path or name (defaults to the workspace you are in)')
    .option('--json', 'Print JSON instead of text')
    .addOption(new Option('--as <who>', 'Act as "user" (a person in their own terminal)').hideHelp())
    .addOption(new Option('--harness <name>', 'Name of the AI tool making the change, for the log').hideHelp());

  const plan = common(program
    .command('plan')
    .description('Read and change the workspace plan')
    .addHelpText('after', `\n${PLAN_EXAMPLES}\n`));

  const action = <O extends PlanCommonOptions, A extends unknown[]>(handler: (context: PlanCommandContext, options: O, ...args: A) => Promise<void>) =>
    async (...args: [...A, O, Command]) => {
      const options = (args[args.length - 1] as Command).optsWithGlobals<O>();
      const positional = args.slice(0, -2) as unknown as A;
      try {
        await handler(await planContext(options), options, ...positional);
      } catch (error) {
        if (options.json) {
          console.log(JSON.stringify({ ok: false, error: error instanceof Error ? error.message : String(error), code: (error as { code?: string }).code }, null, 2));
          process.exitCode = 1;
          return;
        }
        await fail(error);
      }
    };

  common(plan.command('show', { isDefault: true }).description('Show checkpoints, steps, checks and decisions').argument('[id]')
    .option('--all', 'Show the full plan on a moved workspace'))
    .action(action<PlanCommonOptions & { all?: boolean }, [string | undefined]>((context, options, id) => planShow(context, { id, all: options.all })));

  common(plan.command('apply').description('Apply a JSON batch on a moved workspace. Pass a requestId and resend it with the same batch to retry safely.').argument('[json]')
    .option('--file <path>', 'Read the batch from a file or use - for stdin')
    .addHelpText('after', `\nCommon changes (replace what is in <>; "rev" is the item's rev from "ctxspace plan <id>"):\n${PLAN_OP_SHAPES.map((shape) => `  ${shape}`).join('\n')}\n\nLink a picture or document you made to its item with card.add instead of writing its path in the item's text.\nIf a change is refused, read the item again and keep the other person's edits.\n\nThe batch is {"ifRevision":<n>,"dbId":"<id>","requestId":"<unique>","ops":[...]}. Each op is {"op":"<name>", ...fields}; these are the fields it accepts ("answer" takes text or answer):\n${Object.entries(OP_FIELDS).map(([op, fields]) => `  ${op}: ${fields.join(', ')}`).join('\n')}\n\n${MARKS_HELP}\n\nAn add's "as" names what it adds for later ops in the same batch: refer to it as "$<name>" in ${REF_KEYS.join(', ')}. For example:\n  {"ops":[{"op":"add","kind":"checkpoint","text":"Export works","as":"cp"},{"op":"add","kind":"step","text":"Write the writer","under":"$cp"}]}`))
    .action(action<PlanCommonOptions & { file?: string }, [string | undefined]>((context, options, arg) => planApply(context, arg, options.file)));

  common(plan.command('drafts').description('List pending plan drafts'))
    .action(action<PlanCommonOptions, []>((context) => planDrafts(context)));

  common(plan.command('import').description('Preview a pending plan draft and apply a confirmed preview').argument('[digest]')
    .option('--yes', 'Confirm the changes in the preview')
    .option('--preview <token>', 'Bind confirmation to the token printed by the preview')
    .option('--by <who>', 'Name the person or assistant importing the draft', 'user'))
    .action(action<PlanCommonOptions & { yes?: boolean; preview?: string; by?: string }, [string | undefined]>((context, options, digest) => planImport(context, digest, options)));

  common(plan.command('discard').description('Discard a pending draft and keep its saved file').argument('<digest>'))
    .action(action<PlanCommonOptions, [string]>((context, _options, digest) => planDiscard(context, digest)));

  common(plan.command('schema').description('Show the workspace database schema'))
    .action(action<PlanCommonOptions, []>((context) => planSchema(context)));

  common(plan.command('query').description('Run a read-only query on the workspace database').argument('<sql>'))
    .action(action<PlanCommonOptions, [string]>((context, _options, sql) => planQuery(context, sql)));

  common(plan.command('done').description('Tick a step or checkpoint; a checkpoint with a check is ticked only once it passes').argument('<words...>', 'The step or checkpoint, or the start of its words'))
    .action(action<PlanCommonOptions, [string[]]>((context, _options, words) => planDone(context, words.join(' '))));

  common(plan.command('check').description('Run a checkpoint\'s check and keep the result as its proof, without ticking it').argument('[words...]', 'The checkpoint (default: the first open one with a check)'))
    .action(action<PlanCommonOptions, [string[]]>((context, _options, words) => planCheck(context, words.length ? words.join(' ') : undefined)));

  common(plan.command('answer').description('Answer a decision with what the user said').argument('<decision>', 'The decision, or the start of its words').argument('[answer...]')
    .option('-m, --message <text>', 'The answer'))
    .action(action<PlanCommonOptions & { message?: string }, [string, string[]]>((context, options, decision, words) =>
      planAnswer(context, decision, textOf(options.message, words))));

  common(plan.command('add').description('Add a step, under a checkpoint or step, or on its own').argument('<step...>')
    .option('--under <id or words>', 'A checkpoint or step id, or a checkpoint\'s words')
    .option('--request-id <id>', 'On a moved workspace, reuse this ID and the same input to retry'))
    .action(action<PlanCommonOptions & { under?: string; requestId?: string }, [string[]]>((context, options, words) => planAdd(context, { step: words.join(' ') }, options.under, options.requestId)));

  common(plan.command('decide').description('Add a decision only the user can make, under what it holds up').argument('<question...>')
    .option('--under <id or words>', 'A checkpoint or step id, or a checkpoint\'s words')
    .option('--suggest <answer>', 'An answer to suggest (repeat for more)', collect, [])
    .option('--if-no-answer <what>', 'What happens when nobody answers')
    .option('--detail <text>', 'Why it is asked')
    .option('--request-id <id>', 'On a moved workspace, reuse this ID and the same input to retry'))
    .action(action<PlanCommonOptions & { under?: string; suggest: string[]; ifNoAnswer?: string; detail?: string; requestId?: string }, [string[]]>((context, options, words) =>
      planAdd(context, { decision: { question: words.join(' '), suggested: options.suggest, ifNoAnswer: options.ifNoAnswer, detail: options.detail } }, options.under, options.requestId)));

  common(plan.command('now').description('Say which step you are working on now, so the board shows it as Now').argument('[words...]', 'The step, or the start of its words')
    .option('--clear', 'Say that no step is being worked on'))
    .action(action<PlanCommonOptions & { clear?: boolean }, [string[]]>((context, options, words) => {
      if (!options.clear && words.length === 0) throw new PlanFileError('Name the step you are working on, or use --clear.', 'invalid');
      return planNow(context, words.join(' '), Boolean(options.clear));
    }));

  common(plan.command('migrate').description('Move this workspace to its workspace database (the old files go to an archive, and `plan restore` brings them back); --dry-run rehearses and changes nothing')
    .option('--dry-run', 'Rehearse only: build a database in a temp folder, say what it found, change nothing')
    .option('--out <dir>', 'With --dry-run: keep the rehearsal database and files in this folder (never inside the workspace)')
    .option('--status', 'Moved or not, when, the archive, and anything that needs doing')
    .option('--from-backup <name>', 'A moved workspace whose database is missing: bring back this backup from .contextspace/backups/'))
    .action(action<PlanCommonOptions & { dryRun?: boolean; out?: string; status?: boolean; fromBackup?: string }, []>((context, options) => planMigrate(context, options)));

  common(plan.command('restore').description('Undo the move to the workspace database: the old files come back byte for byte, and the database is moved aside, never deleted').argument('<archive>', 'The move\'s archive folder, as `plan migrate --status` names it'))
    .action(action<PlanCommonOptions, [string]>((context, _options, archive) => planRestore(context, archive)));

  common(plan.command('log').description('What changed lately, and who changed it'))
    .action(action<PlanCommonOptions, []>((context) => planLog(context)));

  for (const verb of RETIRED) {
    common(plan.command(verb, { hidden: true }).argument('[words...]').allowUnknownOption())
      .action(action<PlanCommonOptions, [string[]]>((context) => planRetired(context, verb)));
  }
}
