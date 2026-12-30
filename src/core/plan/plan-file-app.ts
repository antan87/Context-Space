/**
 * @module core/plan/plan-file-app
 * The plan as the app shows it, and the changes the user makes there. The app shows PLAN.md's free text as written
 * and its checkpoints, steps and decisions as things to tick and answer, with each checkpoint's proof and what
 * changed lately. Every change re-reads the file and touches only its own lines (core/plan/plan-file-store).
 */

import { PLAN_FILE, PlanFileError, addToPlan, answerDecision, openDecisions, planText, setDone, type NewDecision, type PlanDecision, type PlanStep } from '../../shared/plan-file.js';
import { changePlanFile, clearPlanNow, readPlanChanges, readPlanChecks, readPlanFile, readPlanNow, runPlanCheck, setPlanNow, type PlanFileRead, type PlanNow } from './plan-file-store.js';
import type { PlanFileDecision, PlanFileStep, PlanFileView } from '../../shared/plan.js';
import type { PlanEvidence } from '../../types.js';

const decisionView = (decision: PlanDecision): PlanFileDecision => ({
  key: decision.key, question: decision.question, done: decision.done,
  ...(decision.answer ? { answer: decision.answer } : {}),
  suggested: decision.suggested,
  ...(decision.ifNoAnswer ? { ifNoAnswer: decision.ifNoAnswer } : {}),
  ...(decision.detail ? { detail: decision.detail } : {}),
  ...(decision.checkpoint ? { checkpoint: decision.checkpoint } : {}),
});

/** A step as the app shows it: its words, its tick, the step it is nested under, and the lines under it. */
const stepView = (step: PlanStep): PlanFileStep => ({
  key: step.key, text: step.text, done: step.done,
  ...(step.parent ? { parent: step.parent } : {}),
  ...(step.detail ? { detail: step.detail } : {}),
});

export function planViewOf(read: PlanFileRead, checks: Record<string, PlanEvidence>, changes: Awaited<ReturnType<typeof readPlanChanges>>, now: PlanNow | null): PlanFileView {
  const { plan } = read;
  const free = planText(read.text);
  return {
    file: PLAN_FILE,
    source: read.source,
    title: plan.title,
    intro: free.intro,
    /** Sections of free text after the plan's own lists, as written. */
    sections: free.sections,
    checkpoints: plan.checkpoints.map((checkpoint) => ({
      key: checkpoint.key, title: checkpoint.title, done: checkpoint.done,
      /** The command that proves it; `null` for the workspace's own checks; missing without a check. */
      ...(checkpoint.check !== undefined ? { check: checkpoint.check } : {}),
      ...(checks[checkpoint.key] ? { proof: checks[checkpoint.key] } : {}),
      ...(checkpoint.outcome ? { outcome: checkpoint.outcome } : {}),
      ...(checkpoint.detail ? { detail: checkpoint.detail } : {}),
      steps: checkpoint.steps.map(stepView),
      decisions: checkpoint.decisions.map(decisionView),
    })),
    steps: plan.steps.map(stepView),
    decisions: plan.decisions.map(decisionView),
    /** The decisions that wait for the user's answer. */
    waiting: openDecisions(plan).map((decision) => decision.key),
    changes,
    /** The step someone said they are working on, when it is still an open step. */
    now,
  };
}

/** Everything the Plan tab shows. */
export async function planFileForApp(workspacePath: string) {
  const read = await readPlanFile(workspacePath);
  return planViewOf(read, await readPlanChecks(workspacePath), await readPlanChanges(workspacePath, 15), await readPlanNow(workspacePath, read.plan));
}

/** A change the user makes in the app. `expected` is the item's words as the app showed them. */
export type PlanFileAppChange =
  | { type: 'tick'; key: string; done: boolean; expected: string }
  | { type: 'answer'; key: string; answer: string; expected: string }
  | { type: 'add'; step: string; checkpoint?: string }
  | { type: 'decide'; decision: NewDecision; checkpoint?: string }
  | { type: 'check'; key: string }
  | { type: 'now'; key: string }
  | { type: 'now-clear' }
  | { type: 'reopen'; key: string; reason: string; expected: string };

/**
 * Applies one change as the user and returns a sentence saying what happened. Ticking a checkpoint with a check runs
 * the check first: it is ticked only when the check passes.
 */
export async function changePlanFileForApp(workspacePath: string, change: PlanFileAppChange): Promise<{ message: string }> {
  const by = 'user';
  switch (change.type) {
    case 'tick': {
      const { plan } = await readPlanFile(workspacePath);
      const checkpoint = plan.checkpoints.find((candidate) => candidate.key === change.key);
      if (change.done && checkpoint?.check !== undefined) {
        const evidence = await runPlanCheck(workspacePath, change.key);
        if (!evidence.canProgress) {
          throw new PlanFileError(`"${checkpoint!.title}" stays open: its check ${evidence.lastVerificationStatus === 'timeout' ? 'took too long' : 'failed'}. Fix what fails, then tick it again.`, 'invalid');
        }
      }
      await changePlanFile(workspacePath, (text) => setDone(text, change.key, change.done, change.expected), { by });
      return { message: `${change.done ? 'Ticked' : 'Unticked'} "${change.expected}".` };
    }
    case 'answer':
      await changePlanFile(workspacePath, (text) => answerDecision(text, change.key, change.answer, change.expected), { by });
      return { message: `Answered "${change.expected}".` };
    case 'add':
      await changePlanFile(workspacePath, (text) => addToPlan(text, { step: change.step }, { checkpoint: change.checkpoint }).text, { by });
      return { message: `Added "${change.step.trim()}".` };
    case 'decide':
      await changePlanFile(workspacePath, (text) => addToPlan(text, { decision: change.decision }, { checkpoint: change.checkpoint }).text, { by });
      return { message: `Added the decision "${change.decision.question.trim()}".` };
    case 'reopen':
      // Unticked, with what is wrong as a step under it, where the AI reads it.
      await changePlanFile(workspacePath, (text) => {
        const unticked = setDone(text, change.key, false, change.expected);
        return addToPlan(unticked, { step: `Reopened: ${change.reason}` }, { checkpoint: change.key }).text;
      }, { by });
      return { message: `Reopened "${change.expected}".` };
    case 'now': {
      const { text } = await setPlanNow(workspacePath, change.key, by);
      return { message: `Working on "${text}" now.` };
    }
    case 'now-clear':
      await clearPlanNow(workspacePath);
      return { message: 'No step is marked as being worked on.' };
    case 'check': {
      const evidence = await runPlanCheck(workspacePath, change.key);
      return { message: evidence.canProgress ? 'The check passed.' : `The check ${evidence.lastVerificationStatus === 'timeout' ? 'took too long' : 'failed'}.` };
    }
  }
}
