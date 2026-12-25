/** What the roads say, in plain words. Pure, so every sentence a person reads here is tested. */

import type { RoadGoal, RoadSurprise, RoadsView } from '../../../../../src/shared/roads.js';
import { whoName } from '../../plan/planView.js';
import { stepLabel, storyHeading } from '../areaStory.js';
import { bigAt, type Moment } from './roadReplay.js';

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const fullTitle = (title: string) => stepLabel(title).title;
/** A note before the words themselves, such as "Priority 1 (asked on Monday) · " or "Later · ". */
const LEAD = /^[^·]{1,80}?\s·\s+(?=\S.{8})/u;
/** The same as a sentence of its own, with a date in it: "Later (owner, 14 Dec: another time). " */
const DATED = /^\p{Lu}[\w ]{1,20}\([^)]*\d{1,2} \p{Lu}[a-z]{2}\b[^)]*\)\.\s+(?=\S.{8})/u;
/** An agent's own number for a step: "1e: ", "AS2: ". */
const CODE = /^[A-Z]{0,4}\d+[a-z]?\d?:\s+(?=\S)/;
/** A step's words up to their first natural break: agents write long steps, and a road has little room. */
export const shortTitle = (title: string) => storyHeading(fullTitle(title).replace(LEAD, '').replace(DATED, '').replace(CODE, '')).text;

/** An agent's name inside a sentence: "the AI" where nobody signed. */
export const whoWithin = (by: string) => whoName(by).replace(/^The /, 'the ');

const DAY = 86_400_000;
export function clockText(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}
export function dayText(iso: string, now: number): string {
  const day = (ms: number) => new Date(ms).setHours(0, 0, 0, 0);
  const away = Math.round((day(now) - day(Date.parse(iso))) / DAY);
  if (away === 0) return 'today';
  if (away === 1) return 'yesterday';
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}
export const momentText = (iso: string, now: number) => `${dayText(iso, now)} at ${clockText(iso)}`;

export const bigOf = (surprises: readonly RoadSurprise[]) => surprises.filter((s) => s.size === 'big');
export const smallOf = (surprises: readonly RoadSurprise[]) => surprises.filter((s) => s.size === 'small');

/** The line at the top: what waits for an answer, what is finished, and what left the plan. */
export function headline(roads: RoadsView): string {
  const all = roads.goals.length + roads.quiet.open + roads.quiet.done;
  const asked = roads.held.length ? `${plural(roads.held.length, 'question', 'questions')} for you` : '';
  if (!roads.goals.length && all && !asked) return roads.quiet.open ? 'Nothing new' : `All ${plural(all, 'goal is', 'goals are')} finished`;
  const finished = roads.goals.reduce((n, g) => n + g.finished.length, 0);
  const big = bigOf(roads.surprises).length;
  const small = smallOf(roads.surprises).length;
  const left = big ? `${plural(big, 'surprise', 'surprises')}` : small ? `${plural(small, 'small surprise', 'small surprises')}` : 'no surprises';
  if (asked) return [asked, finished && `${plural(finished, 'step', 'steps')} finished`, (finished || big || small) && left].filter(Boolean).join(', ');
  if (!finished && (big || small)) return `${left[0]!.toUpperCase()}${left.slice(1)}`;
  if (!finished) return roads.quiet.done || roads.goals.some((g) => g.finishedBefore) ? 'Nothing new finished' : 'Nothing finished yet';
  return `${plural(finished, 'step', 'steps')} finished, ${left}`;
}

/** The two lines at the top while the roads are played: what was so by then, and what the line passed last. The time stands at the line. */
export function storyLines(moments: readonly Moment[], passed: number): [string, string] {
  const last = moments[passed - 1];
  if (!last) return ['The plan as you knew it', 'Nothing has happened yet, so every road is straight.'];
  const so = moments.slice(0, passed);
  const surprises = so.filter(bigAt).length;
  const finished = so.filter((m) => m.step).length;
  return [
    `${finished ? `${plural(finished, 'step', 'steps')} finished` : 'Nothing finished yet'}, ${surprises ? plural(surprises, 'surprise', 'surprises') : 'no surprises'}`,
    last.step ? `Finished: ${shortTitle(last.step.title)}` : last.surprise ? `${surpriseTitle(last.surprise)}${last.surprise.items[0] ? `: ${shortTitle(last.surprise.items[0].title)}` : ''}` : '',
  ];
}

export function subline(roads: RoadsView, now: number): string {
  const steps = roads.goals.flatMap((g) => g.finished);
  const asked = steps.filter((s) => s.origin === 'asked').length;
  const added = steps.filter((s) => s.origin === 'added').length;
  const planned = steps.length - asked - added;
  const parts = [
    planned && `${plural(planned, 'was', 'were')} in your plan`,
    asked && `you asked for ${asked}`,
    added && `the agents added ${added}`,
  ].filter(Boolean) as string[];
  const today = dayText(roads.from, now) === 'today';
  const since = `Since ${today ? clockText(roads.from) : dayText(roads.from, now)}`;
  if (!roads.goals.length) return `${since} nothing has changed.`;
  if (!parts.length) return `${since} the plan is as you know it.`;
  const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]!;
  return `${since}: ${list}.`;
}

/** The few words at a bend. */
export function bendLabel(surprises: readonly RoadSurprise[]): string {
  if (surprises.length > 1) return plural(surprises.length, 'surprise', 'surprises');
  const s = surprises[0]!;
  switch (s.kind) {
    case 'dropped': return s.items.length ? `${plural(s.items.length, 'step', 'steps')} dropped` : 'Goal dropped';
    case 'moved': return `${plural(s.items.length, 'step', 'steps')} moved to another goal`;
    case 'rewritten': return `Now: ${shortTitle(s.after ?? '')}`;
    case 'chose': return s.after ?? 'A choice was made for you';
    case 'added': return `${plural(s.items.length, 'step', 'steps')} added`;
  }
}

/** Under the bend: what a person wants to know before they open it. */
export function bendNote(surprises: readonly RoadSurprise[]): string {
  if (surprises.length > 1) return '';
  const s = surprises[0]!;
  if (s.kind === 'chose') return 'Chosen for you';
  if (s.kind === 'rewritten') return s.why ? 'Rewritten' : 'Rewritten, no reason given';
  return s.why ? 'With a reason' : 'No reason given';
}

export function surpriseTitle(s: RoadSurprise): string {
  const who = whoName(s.by);
  const n = s.items.length;
  switch (s.kind) {
    case 'dropped': return n ? `${who} dropped ${n === 1 ? 'a step' : `${n} steps`} from your plan` : `${who} dropped a goal from your plan`;
    case 'moved': return `${who} moved ${n === 1 ? 'a step' : `${n} steps`} to another goal`;
    case 'rewritten': return `${who} changed what a step is about`;
    case 'chose': return `${who} chose something for you`;
    case 'added': return `${who} added ${n === 1 ? 'a step' : `${n} steps`} on the way`;
  }
}

/** Beside the goal's name, only what the road itself does not show at a glance. */
export function goalStatus(goal: RoadGoal, big: number, finished = goal.finished.length): string {
  if (goal.gone) return 'No longer in the plan';
  if (big) return plural(big, 'surprise', 'surprises');
  return finished || goal.finishedBefore ? '' : 'Nothing finished yet';
}

/** What the flags and the end of the road show, in words, for those who cannot see them. */
export function goalWho(goal: RoadGoal): string {
  if (goal.gone) return '';
  if (goal.done) return 'All steps are finished';
  const agents = [...new Set(goal.next.flatMap((n) => n.agents ?? []))].map((a) => whoName(a));
  if (agents.length === 1) return `${agents[0]} is on it`;
  if (agents.length) return `${agents.slice(0, -1).join(', ')} and ${agents[agents.length - 1]} are on it`;
  if (goal.next.some((n) => n.yours)) return 'Waits for you';
  return '';
}

/** What to say to the agent. Put in the chat box for the person to finish and send, never sent by itself. */
export function askWhy(s: RoadSurprise): string {
  const what = s.items.map((i) => `"${shortTitle(i.title)}"`).join(', ');
  switch (s.kind) {
    case 'dropped': return `Why did you drop ${what} from the plan? `;
    case 'moved': return `Why did you move ${what} to another goal? `;
    case 'rewritten': return `Why does "${shortTitle(s.before ?? '')}" now say "${shortTitle(s.after ?? '')}"? `;
    case 'chose': return `About ${what}, where you chose "${s.after ?? ''}": why that? `;
    case 'added': return `Why did you add ${what}? `;
  }
}
export const askOtherway = (s: RoadSurprise) => `About "${shortTitle(s.items[0]?.title ?? '')}": you chose "${s.after ?? ''}". I would rather `;
