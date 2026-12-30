import type { LineNote } from '../../lib/content/lineNotes.js';
/**
 * The Now line: the one line above the Board that says what is happening and what waits for you. What it shows, and where each part
 * goes, is decided here from the plan's focus, the Areas and the news, so that it is tested without the screen.
 */

import type { Focus } from '../plan/focus.js';
import type { PlanFileView } from '../plan/planFile.js';
import { planFocusLine, type PlanFocusLine } from '../plan/planLabels.js';
import { newsEntries, newsTotal, type NewsEntry, type WhatsNewView } from '../plan/whatsNew.js';
import type { BoardArea } from './areas/types.js';
import { authorName } from './boardLayout.js';
import { newsEntryKey } from '../knowledge/knowledgeIndex.js';
import type { KnowledgeEntry } from '../knowledge/knowledgeEntries.js';
import { buildBoardNav, type NavItem } from './boardNav.js';
import { agoText } from '../../lib/time.js';

export interface NowLineParts extends PlanFocusLine {
  canJump: boolean;
  /** The Area the focus is in. */
  area?: string;
  /** "Claude · 5 min ago": only when someone said it. */
  who?: string;
  /** Questions that wait for the user, and what is new since they looked: each part shows only when it is more than zero. */
  waiting: number;
  news: number;
}

/** "claude" is "Claude", the user is "You". */
const nameOf = (by: string) => {
  if (by.toLowerCase() === 'ai') return 'AI';
  const name = authorName(by);
  return name === 'you' ? 'You' : name.charAt(0).toUpperCase() + name.slice(1);
};

function nowLineArea(areas: BoardArea[], focus: Focus | null) {
  const key = focus?.step?.key;
  return areas.find((area) => area.data.current && (!key || area.data.focusStep === key)) ??
    (key ? areas.find((area) => area.planItems?.steps.some((step) => step.key === key)) : undefined);
}

export function nowLineParts(input: { plan?: PlanFileView; planError?: boolean; focus: Focus | null; areas: BoardArea[]; news?: WhatsNewView; now?: Date }): NowLineParts {
  const { areas } = input;
  const focus = input.planError ? null : input.focus;
  const area = nowLineArea(areas, focus);
  const waiting = areas.reduce((sum, candidate) => sum + candidate.data.waitingCount, 0);
  const news = newsTotal(input.news);
  const line = planFocusLine(input.plan, focus, input.planError);
  const ago = focus?.source === 'set' ? agoText(focus.at, input.now) : '';
  return {
    ...line,
    canJump: Boolean(focus && area),
    ...(focus?.step && area && area.data.kind !== 'work' ? { area: area.data.title } : {}),
    ...(focus?.source === 'set' && focus.by ? { who: [nameOf(focus.by), ago].filter(Boolean).join(' · ') } : {}),
    waiting,
    news,
  };
}

/** Accessible name and tooltip for the Now line's "What's new" button: keeps the count without putting raw numbers in the bar. */
export function newsButtonLabel(count: number): string {
  return `What's new: ${count} ${count === 1 ? 'change' : 'changes'} since you looked`;
}

/** Where a press on the Now part goes: the focus Area, and the row of the step in it when there is one. */
export function nowLineTarget(areas: BoardArea[], focus: Focus | null): { areaId: string; nodeId: string | null } | null {
  const area = nowLineArea(areas, focus);
  if (!area) return null;
  return { areaId: area.id, nodeId: focus?.step && area.data.focusStep === focus.step.key ? `row:step:${focus.step.key}` : null };
}

/** The first question that waits, as the Board index jumps to it. */
export function firstWaiting(areas: BoardArea[]): NavItem | null {
  return buildBoardNav(areas, { mode: 'category' }).find((section) => section.waiting)?.items[0] ?? null;
}

export interface NewsLine {
  text: string;
  key?: string;
  /** Where the line goes: an Area (node null) or a card, commit or step in it. None: the line only shows its text. */
  jump?: { areaId: string; nodeId: string | null; readerTarget?: NavItem['readerTarget'] };
  /** A knowledge line: it opens Knowledge in the reader, on the entry (its key) or, when the line cannot name one, at the top. */
  knowledge?: { entry: string | null };
  /** An incoming commits summary line: opens Review directly on the newest commit of that group. */
  reviewCommit?: { repo: string; sha: string };
  /** With `reviewCommit`: the line is a commit note, so Review scrolls the commit's Notes into view. */
  notesInView?: boolean;
  lineNote?: LineNote;
}

/** How many of the newest things the list shows. */
export const NEWS_SHOWN = 8;

/** The newest things of the news list, newest first, each with where it can be found on the board. */
export function newsLines(news: WhatsNewView, areas: BoardArea[], now?: Date, knowledge: readonly KnowledgeEntry[] = []): NewsLine[] {
  const items = buildBoardNav(areas, { mode: 'category' }).flatMap((section) => section.items);
  const areaOfStep = (key: string) => areas.find((area) => area.planItems?.steps.some((step) => step.key === key));
  const jumpOf = (entry: NewsEntry): NewsLine['jump'] => {
    const ref = entry.ref;
    if (!ref) return undefined;
    if (ref.kind === 'commit') {
      const item = items.find((candidate) => candidate.category === 'commits' && candidate.readerTarget?.commit?.sha.startsWith(ref.sha.slice(0, 7)) && candidate.readerTarget.commit.repo === ref.repo);
      return item?.nodeId ? { areaId: item.areaId, nodeId: item.nodeId } : undefined;
    }
    if (ref.kind === 'answer') {
      const area = areas.find((candidate) => candidate.answer?.path === ref.path);
      return area ? { areaId: area.id, nodeId: null } : undefined;
    }
    if (ref.kind === 'document') {
      const item = items.find((candidate) => (candidate.category === 'documents' || candidate.category === 'pictures') && (candidate.readerTarget?.path === ref.name || candidate.title === ref.name));
      return item?.nodeId ? { areaId: item.areaId, nodeId: item.nodeId } : undefined;
    }
    if (ref.kind === 'lineNote' || ref.kind === 'knowledge' || ref.kind === 'incoming' || ref.kind === 'commitNote') return undefined;
    if (ref.removed) return undefined;
    if (ref.item === 'checkpoint') {
      const area = areas.find((candidate) => candidate.checkpointKey === ref.key);
      return area ? { areaId: area.id, nodeId: null } : undefined;
    }
    if (ref.item === 'step') {
      const area = areaOfStep(ref.key);
      const step = area?.planItems?.steps.find((candidate) => candidate.key === ref.key);
      // An open step has a row of its own when it is the one in the Area's head; any other is found by stepping into its Area
      return area ? { areaId: area.id, nodeId: step && !step.done && area.data.focusStep === ref.key ? `row:step:${ref.key}` : null } : undefined;
    }
    const area = areas.find((candidate) => candidate.planItems?.decisions.some((decision) => decision.key === ref.key));
    return area ? { areaId: area.id, nodeId: null } : undefined;
  };
  const dated = newsEntries(news, now).filter((entry) => entry.at).sort((a, b) => Date.parse(b.at!) - Date.parse(a.at!));
  const undated = newsEntries(news, now).filter((entry) => !entry.at);
  const shown = [...dated, ...undated].slice(0, NEWS_SHOWN);
  const lines = shown.map((entry): NewsLine => {
    if (entry.ref?.kind === 'lineNote') return { text: entry.text, lineNote: entry.ref.note };
    if (entry.ref?.kind === 'knowledge') return { text: entry.text, knowledge: { entry: entry.ref.title ? newsEntryKey(knowledge, { title: entry.ref.title, date: entry.ref.date ?? null }) : null } };
    if (entry.ref?.kind === 'commitNote') return { text: entry.text, reviewCommit: { repo: entry.ref.repo, sha: entry.ref.sha }, notesInView: true };
    if (entry.ref?.kind === 'incoming') return { text: entry.text, reviewCommit: { repo: entry.ref.repo, sha: entry.ref.sha } };
    const jump = jumpOf(entry);
    return { text: entry.text, ...(entry.ref?.kind === 'answer' ? { key: `answer:${entry.ref.path}:${news.answers?.items.find((item) => item.path === (entry.ref as { kind: 'answer'; path: string }).path)?.change ?? ''}` } : {}), ...(jump ? { jump } : {}) };
  });
  // The rest is said, not hidden: "and 11 more"
  const counted = shown.filter((entry) => !/^and \d/.test(entry.text))
    .reduce((sum, entry) => sum + (entry.ref?.kind === 'incoming' ? entry.ref.count : 1), 0);
  const rest = newsTotal(news) - counted;
  return rest > 0 ? [...lines, { text: `and ${rest} more` }] : lines;
}
