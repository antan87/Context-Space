/**
 * @module commands/plan
 * `ctxspace plan`: read and change a workspace's plan, run checks and see the change history. Its verbs and options are
 * declared in `plan-cli.ts`.
 *
 * Who acts: the AI, named after its tool when known, or the user at their own terminal with no AI tool around.
 * This keeps the log true; it is not a security boundary.
 */

import { readFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import * as path from 'node:path';
import { assertWorkspaceWriteLocation, resolveWorkspaceQuiet } from '../core/workspace/resolve-workspace.js';
import { runsInsideAiTool } from '../utils/ai-tool.js';
import { callingHarness } from '../harnesses/registry.js';
import { PlanError, type PlanActor } from '../core/plan/plan.js';
import { PLAN_FILE, PlanFileError, addToPlan, answerDecision, findPlanItem, openDecisionWarnings, openDecisions, planItems, setDone, type PlanFile } from '../core/plan/plan-file.js';
import { changePlanFile, clearPlanNow, readPlanChanges, readPlanChecks, readPlanFile, readPlanNow, runPlanCheck, setPlanNow } from '../core/plan/plan-file-store.js';
import { rehearseMigration, renderRehearsal } from '../core/database/plan-migrate-rehearsal.js';
import {
  MoveRefusedError, migrateStatus, migrateWorkspace, recoverDatabase, renderMigrateResult, renderMigrateStatus, renderRecover, renderRestoreResult, restoreWorkspace,
  type MigrateOptions,
} from '../core/database/plan-migrate.js';
import { changePlanDbForApp, PlanDbChangeError, planDbParts, replayPlanAdd } from '../core/plan/plan-db-app.js';
import { applyPlanBatch, planDbJson, planDbText, requirePlanDatabase } from '../core/plan/plan-db-command.js';
import { requireDraftDatabase, type DraftPreview } from '../core/database/workspace-db-drafts.js';
import { runDbWrite } from '../core/database/workspace-db-write.js';
import { readAppDb, storeOf } from '../core/database/workspace-db-app.js';
import { readSwitch } from '../core/workspace-db-switch.js';
import { dbFilePath, runQuery, schemaText } from '../core/workspace-db/index.js';
import { planFileToJson, proofWords, renderPlanChanges, renderPlanStanding, standingLine } from '../core/plan/plan-file-text.js';

/** Options every `ctxspace plan` command takes. */
export interface PlanCommonOptions {
  workspace?: string;
  json?: boolean;
  as?: string;
  harness?: string;
}

/** What a plan command needs from its surroundings; tests supply their own. */
export interface PlanCommandContext {
  workspacePath: string;
  /** Who the log names: `user`, or the AI tool's name (`ai` when unknown). */
  by: string;
  json: boolean;
  print: (text: string) => void;
  now?: Date;
  /** Set by the command line: whether `--workspace` named the workspace. When false, the workspace came from the current folder. */
  explicitWorkspace?: boolean;
  /** The folder the command runs in (the command line sets it). */
  cwd?: string;
}

/**
 * Who makes a change in the plan's older lifecycle commands: the AI, named after its tool when known (`--harness`,
 * CTXSPACE_HARNESS, or Claude Code's CLAUDECODE variable), or the user when they ask for it in their own terminal.
 */
export function resolvePlanActor(options: { as?: string; harness?: string }, env: NodeJS.ProcessEnv, interactive: boolean): PlanActor {
  if (options.as !== undefined && options.as !== 'user' && options.as !== 'agent') {
    throw new PlanError(`--as takes "user" or "agent", not "${options.as}".`, 'invalid');
  }
  const harness = (options.harness ?? env.CTXSPACE_HARNESS ?? callingHarness(env))?.trim().toLowerCase() || undefined;
  const agent: PlanActor = harness ? { by: 'agent', harness } : { by: 'agent' };
  if (options.as === 'agent') return agent;
  if (options.as === 'user' && interactive && !runsInsideAiTool(env)) return { by: 'user' };
  if (options.as === 'user') throw new PlanError('Only the user acts as the user, from their own terminal or the app.', 'not_allowed');
  return agent;
}

/**
 * Who the plan's log names for a change from the command line: the AI tool when it is known, else the user at their
 * own terminal with no AI tool around, else the AI.
 */
export function planChangeBy(options: { as?: string; harness?: string }, env: NodeJS.ProcessEnv, interactive: boolean): string {
  const person = interactive && !runsInsideAiTool(env);
  if (options.as === 'user' && person) return 'user';
  const harness = (options.harness ?? env.CTXSPACE_HARNESS ?? callingHarness(env))?.trim().toLowerCase();
  return harness || (person ? 'user' : 'ai');
}

/**
 * The item the words name: its key, or the words of one item, whole or as the start of exactly one. Several matches
 * are named, so the caller can say which.
 */
export function findByWords(plan: PlanFile, words: string, only?: 'checkpoint' | 'decision' | 'step'): ReturnType<typeof planItems>[number] {
  return findPlanItem(plan, words, only);
}

/** `ctxspace plan`: where the plan stands. */
export async function planShow(context: PlanCommandContext, options: { id?: string; all?: boolean } = {}): Promise<void> {
  if (storeOf(context.workspacePath) === 'database') {
    context.print(context.json && !options.id ? JSON.stringify(await planDbJson(context.workspacePath), null, 2) : await planDbText(context.workspacePath, options));
    return;
  }
  if (options.id || options.all) requirePlanDatabase(context.workspacePath);
  const read = await readPlanFile(context.workspacePath);
  const checks = await readPlanChecks(context.workspacePath);
  context.print(context.json ? JSON.stringify(planFileToJson(read, checks), null, 2) : renderPlanStanding(read, checks, context.now));
}

/** `ctxspace plan log`: what changed lately, and who changed it. */
export async function planLog(context: PlanCommandContext): Promise<void> {
  const root = context.workspacePath;
  const database = storeOf(root) === 'database';
  if (!database) await readPlanFile(root);
  const changes = database ? (await planDbParts(root, 20)).changes : await readPlanChanges(root, 20);
  context.print(context.json ? JSON.stringify({ changes }, null, 2) : renderPlanChanges(changes, context.now));
}

async function readPlanForCommand(root: string) {
  if (storeOf(root) === 'files') return { plan: (await readPlanFile(root)).plan };
  const { read } = await planDbParts(root, 0);
  return { plan: read.plan, read };
}

async function reportDb(context: PlanCommandContext, message: string, fallback: PlanFile, extra?: object): Promise<void> {
  // A committed write still succeeds if a different writer prevents a fresh count.
  const after = await planDbParts(context.workspacePath, 0).then(({ read }) => read.plan, () => fallback);
  report(context, message, after, extra);
}

function report(context: PlanCommandContext, message: string, plan: PlanFile, extra: object = {}): void {
  context.print(context.json ? JSON.stringify({ ok: true, message, ...extra, waitingForTheUser: openDecisions(plan).map((decision) => decision.question) }, null, 2) : `${message}\n${standingLine(plan)}`);
}

/**
 * `ctxspace plan done <words>`: ticks a step or checkpoint. A checkpoint with a check runs it first and is ticked
 * only when it passes; a decision is answered with `answer` instead.
 */
export async function planDone(context: PlanCommandContext, words: string): Promise<void> {
  await assertActsHere(context);
  const { plan, read } = await readPlanForCommand(context.workspacePath);
  const item = findByWords(plan, words);
  if ('question' in item) throw new PlanFileError(`"${item.question}" is a decision: answer it with ctxspace plan answer, and only with what the user said.`, 'invalid');
  // Warnings come from the plan as saved: a decision answered while the check ran is not open any more.
  const finish = (message: string, after: PlanFile | null) => {
    const warnings = after && 'title' in item ? openDecisionWarnings(after, [item.key]) : [];
    report(context, context.json ? message : [message, ...warnings.map((warning) => `Warning: ${warning}`)].join('\n'), after ?? plan, warnings.length ? { warnings } : undefined);
  };
  if (read) {
    const { message } = await changePlanDbForApp(context.workspacePath, { type: 'tick', key: item.key, done: true, expected: 'title' in item ? item.title : item.text }, { by: context.by, read, rerunCheck: true });
    // A committed write still succeeds if a different writer prevents a fresh read.
    finish(message, await planDbParts(context.workspacePath, 0).then(({ read: saved }) => saved.plan, () => null));
    return;
  }
  if ('title' in item && item.check !== undefined) {
    const evidence = await runPlanCheck(context.workspacePath, item.key);
    if (!evidence.canProgress) {
      throw new PlanFileError(`"${item.title}" stays open: its ${proofWords(item, evidence, context.now)}. Fix what fails and run it again.`, 'invalid');
    }
  }
  const name = 'title' in item ? item.title : item.text;
  const after = await changePlanFile(context.workspacePath, (text) => setDone(text, item.key, true, name), { by: context.by });
  finish(`Ticked "${name}".`, after.plan);
}

/** `ctxspace plan check [words]`: runs a checkpoint's check (the first open one by default) without ticking it. */
export async function planCheck(context: PlanCommandContext, words?: string): Promise<void> {
  await assertActsHere(context);
  const { plan, read } = await readPlanForCommand(context.workspacePath);
  const checkpoint = words ? findByWords(plan, words, 'checkpoint') : plan.checkpoints.find((candidate) => !candidate.done && candidate.check !== undefined);
  if (!checkpoint || !('title' in checkpoint)) throw new PlanFileError(`No open checkpoint in ${PLAN_FILE} has a Check: line.`, 'not_found');
  const evidence = read
    ? (await changePlanDbForApp(context.workspacePath, { type: 'check', key: checkpoint.key }, { by: context.by, read, defaultCheck: true })).evidence!
    : await runPlanCheck(context.workspacePath, checkpoint.key);
  const message = `"${checkpoint.title}": ${proofWords(checkpoint, evidence, context.now)}.`;
  if (context.json) context.print(JSON.stringify({ ok: evidence.canProgress, message, proof: evidence }, null, 2));
  else context.print(message);
  if (!evidence.canProgress) process.exitCode = 1;
}

/**
 * `ctxspace plan now <words>`: says which step is being worked on, so the board and the header show it as Now. It is
 * kept beside the plan, not in it, and ticking or removing the step clears it. `--clear` says none.
 */
export async function planNow(context: PlanCommandContext, words: string, clear = false): Promise<void> {
  await assertActsHere(context);
  if (clear) {
    const root = context.workspacePath;
    let had: boolean;
    let cleared: string | undefined;
    if (storeOf(root) === 'database') {
      const { read } = await planDbParts(root, 0);
      // The marker as stored, even on a step that is done since: that is what the board showed as Now.
      const key = await readAppDb(root, (view) => (view.sqlite.prepare('SELECT item_id FROM now WHERE id = 1').get() as { item_id: string } | undefined)?.item_id);
      await changePlanDbForApp(root, { type: 'now-clear' }, { read, by: context.by });
      had = key !== undefined;
      const item = key === undefined ? undefined : planItems(read.plan).find((candidate) => candidate.key === key);
      cleared = item && 'text' in item ? item.text : undefined;
    } else {
      const { plan } = await readPlanFile(root);
      const now = await readPlanNow(root, plan);
      const item = now ? planItems(plan).find((candidate) => candidate.key === now.key) : undefined;
      cleared = item && 'text' in item ? item.text : undefined;
      had = await clearPlanNow(root);
    }
    const message = had
      ? (cleared ? `Cleared Now: "${cleared}" is no longer marked as being worked on.` : 'Cleared Now: no step is marked as being worked on any more.')
      : 'No step was marked as being worked on, so there was nothing to clear.';
    context.print(context.json ? JSON.stringify({ ok: true, message }, null, 2) : message);
    return;
  }
  const { plan, read } = await readPlanForCommand(context.workspacePath);
  const step = findPlanItem(plan, words, 'step');
  const message = read
    ? `${(await changePlanDbForApp(context.workspacePath, { type: 'now', key: step.key }, { by: context.by, read })).message}\nCommit with: Plan-Step: ${step.key}`
    : `Working on "${(await setPlanNow(context.workspacePath, step.key, context.by, context.now)).text}" now.`;
  context.print(context.json ? JSON.stringify({ ok: true, message, key: step.key, by: context.by }, null, 2) : message);
}

/** `ctxspace plan answer <decision> <answer>`: ticks the decision and writes the answer under it. */
export async function planAnswer(context: PlanCommandContext, words: string, answer: string): Promise<void> {
  await assertActsHere(context);
  const { plan, read } = await readPlanForCommand(context.workspacePath);
  const decision = findByWords(plan, words, 'decision');
  if (!('question' in decision)) throw new PlanFileError(`"${words}" is not a decision.`, 'invalid');
  const wordsOfAnswer = answer.replace(/\s+/g, ' ').trim();
  const message = `Answered "${decision.question}": ${wordsOfAnswer}`;
  if (read) {
    if (decision.answer !== undefined) {
      if (decision.answer === wordsOfAnswer) {
        report(context, message, plan);
        return;
      }
      const current = read.revs.get(decision.key);
      throw new PlanDbChangeError(`"${decision.question}" already has an answer at rev ${current}: "${decision.answer}". Read \`ctxspace plan ${decision.key}\` and use \`ctxspace plan apply\` with the observed rev and dbId to change the answer.`, 409, 'rev_conflict');
    }
    await changePlanDbForApp(context.workspacePath, { type: 'answer', key: decision.key, answer, expected: decision.question }, { by: context.by, read });
    await reportDb(context, message, plan);
    return;
  }
  const after = await changePlanFile(context.workspacePath, (text) => answerDecision(text, decision.key, answer, decision.question), { by: context.by });
  report(context, message, after.plan);
}

/**
 * On the database, what `--under` names: any checkpoint or step by its id, else a checkpoint by its words (as before).
 * An unknown one is refused in words about ids, since there is no PLAN.md to read.
 */
function findUnder(plan: PlanFile, under: string) {
  const id = under.trim();
  const byId = planItems(plan).find((item) => item.key === id && ('title' in item || 'text' in item));
  if (byId) return byId;
  try { return findByWords(plan, under, 'checkpoint'); }
  catch (error) {
    if (error instanceof PlanFileError && error.code === 'not_found') {
      const stepByWords = (() => { try { return Boolean(findByWords(plan, under, 'step')); } catch { return false; } })();
      throw new PlanFileError(`No checkpoint or step "${under}" on the plan. Ids: \`ctxspace plan\`.${stepByWords ? ' Words find only a checkpoint; name a step by its id.' : ''}`, 'not_found');
    }
    throw error;
  }
}

/** `ctxspace plan add` and `ctxspace plan decide`: a step or a decision, under a checkpoint or on its own. */
export async function planAdd(
  context: PlanCommandContext,
  entry: { step: string } | { decision: { question: string; suggested?: string[]; ifNoAnswer?: string; detail?: string } },
  under?: string,
  requestId?: string,
): Promise<void> {
  await assertActsHere(context);
  const { plan, read } = await readPlanForCommand(context.workspacePath);
  const name = 'step' in entry ? entry.step : entry.decision.question;
  const added = `Added ${'step' in entry ? 'the step' : 'the decision'} "${name.trim()}"`;
  const requestSource = read && requestId ? JSON.stringify({ shortcut: entry, under, by: context.by }) : undefined;
  if (requestId && requestSource !== undefined) {
    const replay = await replayPlanAdd(context.workspacePath, requestId, requestSource);
    if (replay) {
      const message = `${added}${under ? ` under "${under}"` : ''}.`;
      report(context, context.json ? message : `${message}\nRequest ID: ${requestId}`, plan, { key: replay.key, requestId });
      return;
    }
  }
  const checkpoint = under ? (read ? findUnder(plan, under) : findByWords(plan, under, 'checkpoint')) : undefined;
  const where = checkpoint ? ` under "${'title' in checkpoint ? checkpoint.title : 'text' in checkpoint ? checkpoint.text : ''}"` : '';
  const message = `${added}${where}.`;
  if (read) {
    const change = 'step' in entry ? { type: 'add' as const, ...entry } : { type: 'decide' as const, ...entry };
    const saved = await changePlanDbForApp(context.workspacePath, { ...change, checkpoint: checkpoint?.key }, { by: context.by, read, requestId, requestSource });
    await reportDb(context, context.json ? message : `${message}\nRequest ID: ${saved.requestId}`, plan, { key: saved.key, requestId: saved.requestId });
    return;
  }
  if (requestId !== undefined) requirePlanDatabase(context.workspacePath);
  let key = '';
  const after = await changePlanFile(context.workspacePath, (text) => {
    const added = addToPlan(text, entry, checkpoint ? { checkpoint: checkpoint.key } : {});
    key = added.key;
    return added.text;
  }, { by: context.by });
  report(context, message, after.plan, { key });
}

/** `ctxspace plan apply`: a JSON batch on a moved workspace. */
export async function planApply(context: PlanCommandContext, arg?: string, file?: string): Promise<void> {
  await assertActsHere(context);
  requirePlanDatabase(context.workspacePath);
  if (Number(arg !== undefined) + Number(file !== undefined) !== 1) {
    throw new PlanFileError('Give one JSON argument, --file <path>, or - to read stdin.', 'invalid');
  }
  let source = arg;
  if (file === '-' || arg === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
    source = Buffer.concat(chunks).toString('utf8');
  } else if (file !== undefined) source = await readFile(file, 'utf8');
  let input: unknown;
  try { input = JSON.parse(source!); }
  catch (error) { throw new PlanFileError(`The batch is not valid JSON: ${(error as Error).message}`, 'invalid'); }
  const result = await applyPlanBatch(context.workspacePath, input, context.by);
  if (context.json) context.print(JSON.stringify(result, null, 2));
  else if (result.ok) context.print([`Revision ${result.revision}${result.replayed ? ' (already applied)' : ''}`, ...result.changed, ...(result.requestId ? [`Request ID: ${result.requestId}`] : []), ...('warnings' in result ? result.warnings.map((warning) => `Warning: ${warning}`) : [])].join('\n'));
  else context.print([`Revision ${result.revision}. No changes applied.`, ...result.errors.map((issue) => issue.message)].join('\n'));
  if (!result.ok) process.exitCode = 1;
}

async function withDrafts(context: PlanCommandContext): Promise<string> {
  await assertActsHere(context);
  requireDraftDatabase(context.workspacePath);
  return context.workspacePath;
}

/** `ctxspace plan drafts`: the pending edits to the exported plan. */
export async function planDrafts(context: PlanCommandContext): Promise<void> {
  const { drafts } = await runDbWrite(await withDrafts(context), { type: 'draft-list' });
  context.print(context.json ? JSON.stringify({ drafts }, null, 2) : drafts.length
    ? drafts.map((draft) => `${draft.digest}  ${draft.at}  ${draft.file}  +${draft.added} −${draft.removed} lines (${draft.bytes} bytes)`).join('\n')
    : 'There are no pending drafts.');
}

/** `ctxspace plan discard <digest>`. */
export async function planDiscard(context: PlanCommandContext, digest: string): Promise<void> {
  const result = await runDbWrite(await withDrafts(context), { type: 'draft-discard', digest });
  context.print(context.json ? JSON.stringify(result, null, 2) : 'Draft discarded. Its saved file is kept.');
}

function draftPreviewWords(preview: DraftPreview): string {
  const lines = [`Draft ${preview.digest} against database revision ${preview.revision}`];
  if (!preview.baseKnown) lines.push('The original export could not be found. Every change needs confirmation.');
  for (const match of preview.matched) lines.push(`Matched by words: ${match}`);
  for (const change of preview.changes) {
    const before = change.before?.split('\n').map((line) => `  - ${line}`) ?? [];
    const after = change.after?.split('\n').map((line) => `  + ${line}`) ?? [];
    lines.push(`${change.conflict ? 'Conflict · ' : ''}${change.kind}${change.confirm ? ' (confirm)' : ''}`, ...before, ...after);
  }
  if (!preview.changes.length) lines.push('The draft has no changes to apply.');
  lines.push(`To confirm, run: ctxspace plan import ${preview.digest} --yes --preview ${preview.token}`);
  return lines.join('\n');
}

/** `ctxspace plan import [digest]`: previews a pending draft, or applies a confirmed preview. */
export async function planImport(context: PlanCommandContext, digest: string | undefined, options: { yes?: boolean; preview?: string; by?: string }) {
  const root = await withDrafts(context);
  if (!digest) {
    const { drafts } = await runDbWrite(root, { type: 'draft-list' });
    if (drafts.length !== 1) throw new PlanFileError(drafts.length ? 'More than one draft is pending. Use its digest from ctxspace plan drafts.' : 'There are no pending drafts.', 'invalid');
    digest = drafts[0]!.digest;
  }
  if (!options.yes || !options.preview) {
    const preview = await runDbWrite(root, { type: 'draft-preview', digest });
    context.print(context.json ? JSON.stringify(preview, null, 2) : draftPreviewWords(preview));
    if (options.yes) process.exitCode = 1;
    return;
  }
  const result = await runDbWrite(root, { type: 'draft-import', digest, token: options.preview, by: options.by ?? 'user' });
  context.print(context.json ? JSON.stringify(result, null, 2) : result.ok ? `Draft imported at revision ${result.revision}.`
    : [result.error, ...(result.preview ? [draftPreviewWords(result.preview)] : [])].join('\n'));
  if (!result.ok) process.exitCode = 1;
}

/** The workspace and the actor a command from the command line works with. */
export async function planContext(options: PlanCommonOptions): Promise<PlanCommandContext> {
  const workspacePath = await resolveWorkspaceQuiet(options.workspace);
  if (!workspacePath) throw new PlanFileError('No workspace here. Run this inside a workspace folder, or pass --workspace <path>.', 'not_found');
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
  return { workspacePath, by: planChangeBy(options, process.env, interactive), json: Boolean(options.json), print: (text) => console.log(text), explicitWorkspace: Boolean(options.workspace), cwd: process.cwd() };
}

const real = (p: string) => { try { return realpathSync.native(p); } catch { return path.resolve(p); } };

async function assertActsHere(context: PlanCommandContext): Promise<void> {
  if (context.explicitWorkspace === false) await assertWorkspaceWriteLocation(context.workspacePath, context.cwd);
}

/**
 * `ctxspace plan migrate --dry-run`: builds a database from today's files in a folder of its own and says what it found.
 * Exit code 0 when everything maps and the plan round-trips, 3 when it worked but something is listed, 1 when it failed.
 */
export async function planMigrate(
  context: PlanCommandContext,
  options: { dryRun?: boolean; out?: string; status?: boolean; fromBackup?: string },
  seams: Pick<MigrateOptions, 'afterStep' | 'findOlderWriters' | 'backup'> = {},
): Promise<void> {
  await assertActsHere(context);
  const modes = [options.dryRun, options.status, options.fromBackup !== undefined].filter(Boolean).length;
  if (modes > 1) throw new PlanFileError('Use one of --dry-run, --status and --from-backup at a time.', 'invalid');
  if (options.status) {
    const status = await migrateStatus(context.workspacePath);
    context.print(context.json ? JSON.stringify(status, null, 2) : renderMigrateStatus(status));
    return;
  }
  const root = real(context.workspacePath);
  if (options.dryRun) {
    if (readSwitch(root)) throw new PlanFileError(`This workspace was moved to the workspace database already (or a move or restore is under way), so there is nothing to rehearse. See \`ctxspace plan migrate --status\`.`, 'conflict');
    const report = await rehearseMigration(context.workspacePath, { out: options.out });
    context.print(context.json ? JSON.stringify(report, null, 2) : renderRehearsal(report));
    if (report.exitCode !== 0) process.exitCode = report.exitCode;
    return;
  }
  if (options.out) throw new PlanFileError('--out is for the rehearsal (--dry-run): the move itself writes only inside the workspace.', 'invalid');
  try {
    // A moved workspace whose database went missing: bring it back (never start an empty one), or say how.
    if (options.fromBackup !== undefined || (readSwitch(root)?.state === 'on' && !existsSync(dbFilePath(root)))) {
      const recovered = await recoverDatabase(context.workspacePath, { fromBackup: options.fromBackup, by: context.by });
      context.print(context.json ? JSON.stringify({ ok: true, ...recovered }, null, 2) : renderRecover(recovered));
      return;
    }
    const result = await migrateWorkspace(context.workspacePath, { by: context.by, now: context.now, ...seams });
    const instructionsProblem = await regeneratePlanInstructions(result.workspace);
    if (instructionsProblem) result.instructionsProblem = instructionsProblem;
    context.print(context.json ? JSON.stringify({ ok: true, ...result }, null, 2) : renderMigrateResult(result));
  } catch (error) {
    if (!(error instanceof MoveRefusedError) || !context.json) throw error;
    context.print(JSON.stringify({ ok: false, error: error.message, code: error.code, ...(error.report ? { report: error.report } : {}), ...(error.olderWriters ? { olderWriters: error.olderWriters } : {}) }, null, 2));
    process.exitCode = 1;
  }
}

/** `ctxspace plan restore <archive>`: undoes the move to the workspace database; the old files come back byte for byte. */
export async function planRestore(context: PlanCommandContext, archive: string): Promise<void> {
  await assertActsHere(context);
  const result = await restoreWorkspace(context.workspacePath, archive, { by: context.by }, context.cwd ?? process.cwd());
  const instructionsProblem = await regeneratePlanInstructions(result.workspace);
  if (instructionsProblem) result.notes.push(instructionsProblem);
  context.print(context.json ? JSON.stringify({ ok: true, ...result }, null, 2) : renderRestoreResult(result));
}

async function regeneratePlanInstructions(root: string): Promise<string | undefined> {
  try {
    const { refreshWorkspace } = await import('../workspaces/refresh.js');
    await refreshWorkspace(root, { planCutover: true });
  } catch (error) {
    return `Could not refresh the assistant instructions and skills (${error instanceof Error ? error.message : String(error)}). Run \`ctxspace refresh\`.`;
  }
}

/** `ctxspace plan schema`. */
export async function planSchema(context: PlanCommandContext): Promise<void> {
  requirePlanDatabase(context.workspacePath);
  context.print(schemaText());
}

/** `ctxspace plan query <sql>`: read only. */
export async function planQuery(context: PlanCommandContext, sql: string): Promise<void> {
  requirePlanDatabase(context.workspacePath);
  const result = await runQuery(context.workspacePath, sql);
  context.print(context.json ? JSON.stringify(result, null, 2) : [result.columns.join('  '), ...result.rows.map((row) => result.columns.map((column) => String(row[column] ?? '')).join('  '))].join('\n'));
}

/** An older verb that no longer exists: says what to do instead. */
export async function planRetired(context: PlanCommandContext, verb: string): Promise<void> {
  if (storeOf(context.workspacePath) === 'database') {
    throw new PlanFileError(`"ctxspace plan ${verb}" is gone. Read the plan with "ctxspace plan" and change it by id with "ctxspace plan apply".`, 'invalid');
  }
  throw new PlanFileError(`"ctxspace plan ${verb}" is gone: the plan is ${PLAN_FILE} now. Edit it directly, for example rewrite or remove the step, or say why under it. Run "ctxspace plan --help" for the few commands left.`, 'invalid');
}
