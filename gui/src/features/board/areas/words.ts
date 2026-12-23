/**
 * The words an Area is described with, and how wide they are when drawn.
 */

import { focusWord } from '../../plan/focus.js';
import { areaCountItems } from '../boardCountNav.js';
import type { AreaData, AreaFoldData } from './types.js';

const EM = { narrow: 0.3, wide: 0.9, capital: 0.68, other: 0.54 } as const;

export const stepsText = (data: { stepsDone: number; stepsTotal: number }) =>
  data.stepsTotal ? `${data.stepsDone} of ${data.stepsTotal} ${data.stepsTotal === 1 ? 'step' : 'steps'}` : 'No steps';

/** Estimate the count's width at --type-board-meta-size (13.5 px). */
export const stepCountWidth = (text: string) => Math.ceil(textEm(text) * 13.5);

export const waitingText = (waiting: number) =>
  waiting === 1 ? 'Waits for you' : `${waiting} wait for you`;

/** The Areas that are not plan work: they have no steps to count, no progress bar and no "Now". */
export const isStepless = (kind: AreaData['kind']) => kind === 'work' || kind === 'files' || kind === 'questions';

/** What the focus Area calls itself: "Now" only when a step in it is marked, "Last worked on" when work last happened there, else "Next up". */
export const areaFocusWord = (data: Pick<AreaData, 'nowSet' | 'focusSource'>): 'Now' | 'Last worked on' | 'Next up' =>
  focusWord({ source: data.nowSet ? 'set' : data.focusSource === 'recent' ? 'recent' : 'plan' });

/** The fold names any waiting questions, open cards that did not fit, and completed work. */
export function foldLabel(data: AreaFoldData): string {
  if (data.expanded) return 'Show fewer';
  const parts: string[] = [];
  if (data.waitingCount) {
    parts.push(`${data.waitingCount} ${data.waitingCount === 1 ? 'question' : 'questions'}`);
  }
  const doneCards = data.doneCount ?? (data.kind === 'done' ? data.count : 0);
  const doneCheckpoints = data.doneCheckpointCount ?? doneCards;
  const moreCards = data.moreCount ?? 0;
  if (moreCards) parts.push(`${moreCards} more`);
  if (doneCheckpoints) parts.push(`${doneCheckpoints} ${doneCheckpoints === 1 ? 'checkpoint' : 'checkpoints'} done`);
  if (data.planDone) parts.push('plan done');
  return parts.length > 0 ? parts.join(' · ') : `${data.count} more`;
}

/** What an Area card counts, as words: "2 notes", "1 commit". Nothing that is zero. */
export function areaCounts(data: AreaData): string[] {
  return areaCountItems(data).map((item) => item.label);
}

/** The width of a text in ems, guessed without the browser from the width of each kind of letter (`EM`): times the font size, it is px. */
export function textEm(text: string): number {
  let em = 0;
  for (const letter of text) {
    em += /[WMm@]/.test(letter) ? EM.wide : /[A-Z]/.test(letter) ? EM.capital : /[ijl.,;:!'|tfrI ]/.test(letter) ? EM.narrow : EM.other;
  }
  return em;
}
