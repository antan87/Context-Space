import { firstWorkable, focusText, type Focus } from './focus.js';
import { stepsDone, type PlanFileStep, type PlanFileView } from './planFile.js';

export const PLAN_READ_ERROR = 'Could not read the plan';

export function checkpointReadyToFinish(focus: Focus | null | undefined): boolean {
  const checkpoint = focus?.checkpoint;
  return Boolean(checkpoint && !focus?.step && !checkpoint.done
    && checkpoint.steps.length && checkpoint.steps.every(step => step.done));
}

export interface PlanFocusLine {
  word: 'Now' | 'Next up' | null;
  text: string;
  label: string;
}

/** Describe the current focus without choosing a different card. */
export function planFocusLine(plan: Pick<PlanFileView, 'checkpoints' | 'steps'> | undefined, focus: Focus | null, planError = false): PlanFocusLine {
  if (planError) return { word: null, text: PLAN_READ_ERROR, label: PLAN_READ_ERROR };
  let word: PlanFocusLine['word'] = focus?.source === 'set' ? 'Now' : 'Next up';
  let text = focusText(focus);
  if (!focus?.step && focus?.checkpoint) {
    const { checkpoint } = focus;
    const open = checkpoint.steps.find(step => !step.done);
    text = open ? focusText({ step: open, checkpoint })
      : checkpointReadyToFinish(focus) ? `finish ${text} · its steps are done`
        : `${text} · no steps yet`;
  } else if (!focus && plan) {
    // Older plans can have open steps under a ticked checkpoint. Main leaves the Board focus alone.
    const steps = [...plan.checkpoints.flatMap(checkpoint => checkpoint.steps), ...plan.steps];
    const open = plan.checkpoints.map(checkpoint => firstWorkable(checkpoint.steps)).find(Boolean)
      ?? firstWorkable(plan.steps) ?? steps.find(step => !step.done);
    if (open) text = focusText({ step: open, checkpoint: null });
    else {
      word = null;
      text = plan.checkpoints.length || steps.length ? 'All done' : 'No plan yet';
    }
  } else if (!focus) {
    word = null;
    text = 'Loading the plan…';
  }
  return { word, text, label: word ? `${word}: ${text}` : text };
}

export function checkpointProgressText(done: number, total: number): string {
  return `${done} of ${total} ${total === 1 ? 'checkpoint' : 'checkpoints'} done`;
}

export type PlanProgressInput = { checkpoints: readonly { done: boolean; steps: PlanFileStep[] }[]; steps: PlanFileStep[] };

/** The text and bar use the same tally. Steps are secondary when the plan has checkpoints. */
export function workspacePlanProgress(plan: PlanProgressInput) {
  const steps = stepsDone({ steps: [...plan.checkpoints.flatMap(checkpoint => checkpoint.steps), ...plan.steps] });
  const stepText = steps.total > 0 ? `${steps.done} of ${steps.total} ${steps.total === 1 ? 'step' : 'steps'}` : undefined;
  const total = plan.checkpoints.length;
  if (!total) return { ...steps, text: stepText ?? 'No plan yet', stepText };
  const done = plan.checkpoints.filter(checkpoint => checkpoint.done).length;
  return { done, total, text: checkpointProgressText(done, total), stepText };
}

/** Shared API errors use the legacy workflow term. Translate it in GUI error messages. */
export function checkpointErrorText(message: string): string {
  return message.replace(/"[^"]*"|(?<![./-])\b[Mm]ilestones?\b(?![./-]\w)/g, word =>
    word.startsWith('"') ? word : (word.startsWith('M') ? 'Checkpoint' : 'checkpoint') + (word.endsWith('s') ? 's' : ''),
  );
}
