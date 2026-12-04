/**
 * An Area of the plan (a checkpoint, or the plan's own steps) read as a story: its steps as a list, top down, in the
 * order a person asks about them (why it exists, what waits for you, what is being worked on, what was just finished,
 * what comes next, later, and what was done earlier), and what belongs to no step. Each entry holds the things that
 * belong to it, so the step that is shown large says all of it. Pure: the same Area always gives the same story.
 *
 * The id of an entry is the id the rest of the Board already uses for that place (`row:step:<key>` for a step,
 * `lane:board` for what is tied to no step), so a jump, the trail and Back name entries as they named rows.
 */

import { plainText, stripHeadingColon } from '../../lib/plainText.js';
import type { PlanFileChange, PlanFileStep } from '../plan/planFile.js';
import type { WhatsNewView } from '../plan/whatsNew.js';
import type { BoardArea } from './boardAreas.js';
import { extractFreshSets } from './boardAreas.js';
import type { BoardCard } from './boardData.js';
import { BOARD_SIZE, cardPlan, commitsSince, shortStepTitle, shownOrder, uniqueId, type BoardDecision, type LaneCard } from './boardLayout.js';
import { compact, ITEM_HEIGHT, uncommittedItem, workspaceFileHeight } from './boardRows.js';
import { isPicturePath } from './boardLayout.js';
import { stepWorkspaceFileNodeId, workspaceFileToLaneCard } from './workspaceFilesArea.js';
import { filesChangedText } from '../changes/changeSummary.js';
import { groupPictures, lineShas, matchesLineSha, pictureCounts, type PictureTile } from './areaStoryArtifacts.js';

export type StoryGroupId = 'why' | 'waiting' | 'now' | 'open' | 'finished' | 'earlier' | 'loose';
export type StoryState = 'why' | 'waiting' | 'current' | 'next' | 'open' | 'done' | 'loose';

/** A part of the entry tied to no step: its pictures and files, notes, documents, or the commits of one repository. */
export interface StorySection { id: string; title: string; caption?: string; warning?: string; items: LaneCard[] }

export interface StoryEntry {
  /** The id the Board uses for this place: `row:why`, `decision:<key>`, `row:step:<key>` or `lane:board`. */
  id: string;
  group: StoryGroupId;
  kind: 'why' | 'decision' | 'step' | 'loose';
  state: StoryState;
  /** The step's short code, such as `DC2`, when its words start with one. */
  label?: string;
  /** The words to show: the step's short title (never cut: the list wraps it to 3 lines), the question, or the group's name. */
  title: string;
  /** The large heading, when it is shorter than the title (`storyHeading`): the whole words then follow under it. */
  headline?: string;
  /** The step's own words as the plan has them (for ticking and asking). */
  text?: string;
  /** The lines under it, as Markdown. */
  detail?: string;
  /** A checkpoint's outcome, for the entry of why it exists. */
  outcome?: string;
  /** The step it is nested under, when that one is a heading for it. */
  heading?: string;
  stepKey?: string;
  rev?: number;
  done?: boolean;
  decision?: BoardDecision;
  /** Everything it holds, in the order it is shown. */
  items: LaneCard[];
  pictures?: PictureTile[];
  /** Only the entry tied to no step: what it holds, part by part. */
  sections?: StorySection[];
  /** One quiet line: what it holds and when it was done. */
  meta: string;
  /** How many of its things are new since the person last looked, or 1 for a step whose plan line changed. */
  fresh: number;
  /** When the step was done, as the app knows it (a tick in the plan's changes, or a commit naming it). */
  doneAt?: number;
  /** The newest commit naming the step. */
  sha?: string;
}

export interface StoryGroup { id: StoryGroupId; title: string; entries: StoryEntry[] }

export interface AreaStoryView {
  groups: StoryGroup[];
  /** Every entry, top down. */
  entries: StoryEntry[];
  /** The entry shown on arrival: Now, else the next open step, else Just finished, else the first one. */
  arrival: string | null;
}

export const WHY_ENTRY = 'row:why';
export const LOOSE_ENTRY = 'lane:board';
export const stepEntryId = (key: string) => `row:step:${key}`;
export const decisionEntryId = (key: string) => `decision:${key}`;

/** The Areas drawn as a story: those of the plan. Answers, the workspace files and the work outside the plan keep their rows. */
export const isStoryArea = (area: Pick<BoardArea, 'kind'> | null | undefined): boolean => area?.kind === 'checkpoint' || area?.kind === 'plan';

/**
 * Two columns (the list beside one step) when the story is at least this wide; narrower, the list and the step take turns. The story is
 * about 890 px wide in a 1280 px window on the Board (two columns), 710 px at 1100 and about 500 px in Split (one).
 */
export const STORY_TWO_COLUMNS = 860;
/** The width of the list beside the step. */
export const STORY_LIST_WIDTH = 320;
export const storyColumns = (width: number): 1 | 2 => (width >= STORY_TWO_COLUMNS ? 2 : 1);

/** The keys of the open steps that have open steps under them, however deep: headings, not steps to work on. A step whose children are all done is a real step. */
export function headingKeys(steps: ReadonlyArray<PlanFileStep>): Set<string> {
  const byKey = new Map(steps.map((entry) => [entry.key, entry]));
  const headings = new Set<string>();
  for (const entry of steps) {
    if (entry.done) continue;
    // Each open step marks the open steps above it; a step nested under a done step still reaches the open ones further up
    const seen = new Set<string>();
    for (let up = entry.parent ? byKey.get(entry.parent) : undefined; up && !seen.has(up.key); up = up.parent ? byKey.get(up.parent) : undefined) {
      seen.add(up.key);
      if (!up.done) headings.add(up.key);
    }
  }
  return headings;
}

const LABEL = /^(DB-new|[A-Z][A-Za-z]{0,3}\d+[a-z]?\d?):\s+/;

/** A step's short code (`DC2`, `DB4b`) and its title without it: the whole short title, never cut (the list wraps it to 3 lines). */
export function stepLabel(text: string): { label?: string; title: string } {
  // A heading's words may end in a colon ("**Polish**:"): it is said without it, as everywhere on the Board
  const title = stripHeadingColon(shortStepTitle(text, 2000));
  const match = LABEL.exec(title);
  if (!match) return { title };
  const rest = title.slice(match[0].length).trim();
  return rest ? { label: match[1], title: rest[0]!.toUpperCase() + rest.slice(1) } : { title };
}

/** About two lines of the large heading at 1440. */
export const STORY_HEADING_MAX = 120;

/**
 * The large heading of a step: its title up to its first natural break, so a person reads what the step is at a glance; its whole
 * words follow under it ("In the plan"). A break is the end of the first sentence, the start of an aside (" ("), or a ": " after a
 * lead of three words or more (a one-word code such as "DB-new:" is part of the title). A head shorter than 12 characters is no
 * break. Without a break, or still longer than about two lines, it is cut at whole words with "…". `cut` says whether words were left out.
 * With the step's Markdown it never cuts inside the words of a code span or a link label.
 */
export function storyHeading(markdown: string): { text: string; cut: boolean } {
  // Mask inline code and links while cleaning the title. Restoring them at their exact offsets keeps repeated words distinct.
  const inline: string[] = [];
  const masked = markdown.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!?\[[^\]]*\](?:\((?:[^()\s]|\([^()]*\))*(?:\s+"[^"]*")?\)|\[[^\]]*\])?/g, (match) => {
    inline.push(match);
    return `\uE100${inline.length - 1}\uE101`;
  });
  const { label, title } = stepLabel(masked);
  const spans: Array<[number, number]> = [];
  let shift = 0;
  const words = title.replace(/\uE100(\d+)\uE101/g, (token: string, index: string, offset: number) => {
    const raw = inline[Number(index)];
    if (raw === undefined) return token;
    let text = plainText(raw);
    if (label && offset === 0 && text) text = text[0]!.toUpperCase() + text.slice(1);
    const start = offset + shift;
    spans.push([start, start + text.length]);
    shift += text.length - token.length;
    return text;
  });
  const insideSpan = (index: number) => spans.find(([start, end]) => index > start && index < end);
  const trimEnding = (index: number) => {
    const protectedEnd = spans.findLast(([, end]) => end <= index)?.[1] ?? 0;
    return words.slice(0, protectedEnd) + words.slice(protectedEnd, index).replace(/[\s,;:.\-–—]+$/, '');
  };
  const breaks: number[] = [];
  for (const match of words.matchAll(/ \(/g)) breaks.push(match.index);
  for (const match of words.matchAll(/[.!?](?=\s+["'“(`A-Z])/g)) {
    if (!/\b(?:e\.g|i\.e|etc|vs)$/i.test(words.slice(0, match.index))) breaks.push(match.index);
  }
  for (const match of words.matchAll(/: /g)) {
    if (words.slice(0, match.index).trim().split(/\s+/).length >= 3) breaks.push(match.index);
  }
  const at = breaks.filter((index) => !insideSpan(index) && words.slice(0, index).trim().length >= 12).sort((a, b) => a - b)[0];
  const whole = trimEnding(words.length);
  let head = at === undefined ? whole : trimEnding(at);
  if (head.length > STORY_HEADING_MAX) {
    const limit = STORY_HEADING_MAX - 1;
    let space = head.lastIndexOf(' ', limit);
    while (space > 0 && insideSpan(space)) space = head.lastIndexOf(' ', space - 1);
    const span = insideSpan(limit);
    const end = space > 0 ? space : span ? (span[0] || span[1]) : limit;
    if (end < head.length) head = `${trimEnding(end)}…`;
  }
  // A title that only ends in a full stop is not cut
  return { text: head, cut: head !== whole };
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
const DAY = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
export const dayText = (at: number) => DAY.format(new Date(at));
const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

/** What a list of things holds, in words: "4 pictures · 2 documents · 1 note · 1 commit". */
export function holdsText(items: ReadonlyArray<LaneCard>, tiles?: readonly PictureTile[]): string[] {
  let pictures = 0; let documents = 0; let notes = 0; let commits = 0; let pending = 0;
  for (const item of items) {
    const data = item.data as { group?: string; fileType?: string; path?: string };
    if (item.type === 'file') {
      if (data.group === 'pictures' || (data.path && isPicturePath(data.path))) pictures += 1; else documents += 1;
    } else if (item.type === 'document') documents += 1;
    else if (item.type === 'note') notes += 1;
    else if (item.type === 'commit') commits += 1;
    else if (item.type === 'uncommitted') pending += 1;
  }
  return [
    pictures ? tiles ? pictureCounts(tiles) : plural(pictures, 'picture', 'pictures') : '',
    documents ? plural(documents, 'document', 'documents') : '',
    notes ? plural(notes, 'note', 'notes') : '',
    commits ? plural(commits, 'commit', 'commits') : '',
    pending ? 'work not committed' : '',
  ].filter(Boolean);
}

/** Whether a thing is drawn as a picture tile: a picture, linked to the step or put on the board. */
export const isPictureItem = (item: LaneCard) => {
  const data = item.data as { group?: string; path?: string };
  return item.type === 'file' && (data.group === 'pictures' || Boolean(data.path && isPicturePath(data.path)));
};
/** Whether a thing is drawn as a one-line document row. */
export const isDocumentRow = (item: LaneCard) => item.type === 'file' && ['documents', 'pages'].includes((item.data as { group?: string }).group ?? '');

const commitKey = (repo: string, sha: string) => JSON.stringify([repo, sha.toLowerCase()]);

const isFreshItem = (item: LaneCard) => Boolean((item.data as { fresh?: boolean }).fresh);

export interface AreaStoryOptions {
  /** What changed in the plan lately: a tick says when a step was done. */
  changes?: ReadonlyArray<PlanFileChange>;
  news?: WhatsNewView;
  now?: number;
}

/** The story of an Area of the plan. An Area that is not one has no entries. */
export function areaStory(area: BoardArea, options: AreaStoryOptions = {}): AreaStoryView {
  if (!isStoryArea(area)) return { groups: [], entries: [], arrival: null };
  const now = options.now ?? Date.now();
  const nowDate = new Date(now);
  const taken = new Set<string>();
  const steps = area.planItems?.steps ?? [];
  const stepKeys = new Set(steps.map((entry) => entry.key));
  const titleOf = new Map(steps.map((entry) => [entry.key, shortStepTitle(entry.text)]));

  // The board's own cards: on their step, or tied to none. A picture or a document put on the board is drawn as a tile or a row.
  const byStep = new Map<string, BoardCard[]>();
  const loose: BoardCard[] = [];
  for (const card of shownOrder(area.cards)) {
    if (card.step && stepKeys.has(card.step)) byStep.set(card.step, [...(byStep.get(card.step) ?? []), card]);
    else loose.push(card.kind === 'file' ? { ...card, step: undefined } : card);
  }
  const plan = (card: BoardCard): LaneCard => {
    const item = compact(cardPlan(card, now));
    const data = item.data as { path?: string };
    if (item.type === 'file' && data.path && isPicturePath(data.path)) return { ...item, height: ITEM_HEIGHT.file, data: { ...item.data, group: 'pictures', details: true } as LaneCard['data'] };
    return item;
  };

  // Old completion lines named the commit directly. A short SHA must identify just one loaded commit.
  const loadedRepos = options.news?.commits ?? area.repos.map((repo) => ({ ...repo.repo, commits: repo.commits }));
  const stepByCommit = new Map<string, Set<string>>();
  for (const step of steps) {
    for (const token of lineShas(step.text)) {
      const matches = new Set(loadedRepos.flatMap((repo) => repo.commits
        .filter((commit) => matchesLineSha(commit.sha, token)).map((commit) => commitKey(repo.repo, commit.sha))));
      if (matches.size !== 1) continue;
      const match = [...matches][0]!;
      const owners = stepByCommit.get(match) ?? new Set<string>();
      owners.add(step.key);
      stepByCommit.set(match, owners);
    }
  }
  // The commits: each one naming a step of this Area (`Plan-Step:`) is that step's, the others are the repository's
  const stepCommits = new Map<string, Array<{ item: LaneCard; at: number; sha: string }>>();
  const repoSections: StorySection[] = [];
  const news = options.news;
  const since = news ? commitsSince(news) : { count: (n: number) => `${n} commits` };
  const pending = new Map((area.data.current ? (area.uncommitted ?? []) : []).map((entry) => [entry.repoName, entry]));
  for (const repo of area.repos) {
    const rest: LaneCard[] = [];
    repo.commits.forEach((commit, index) => {
      const item = repo.cards[index];
      if (!item) return;
      const shown = compact(item);
      const owners = stepByCommit.get(commitKey(repo.repo.repo, commit.sha));
      const key = commit.steps?.length ? commit.steps.find((id) => stepKeys.has(id))
        : owners?.size === 1 ? [...owners][0] : undefined;
      if (key) stepCommits.set(key, [...(stepCommits.get(key) ?? []), { item: shown, at: Date.parse(commit.at) || 0, sha: commit.sha.slice(0, 7) }]);
      else rest.push(shown);
    });
    const changes = pending.get(repo.repo.repo);
    pending.delete(repo.repo.repo);
    const items = [...(changes ? [uncommittedItem(changes, taken)] : []), ...rest];
    if (items.length === 0 && !repo.repo.problem) continue;
    repoSections.push({
      id: repo.laneId, title: repo.repo.repo, items,
      // As the row said: how many commits the repository has here, counting those not drawn
      caption: repo.commits.length + repo.repo.more > 0 ? since.count(repo.commits.length + repo.repo.more, repo.repo.moreAtLeast) : undefined,
      ...(repo.repo.problem ? { warning: `Could not be read: ${repo.repo.problem}` } : {}),
    });
  }
  for (const changes of pending.values()) {
    repoSections.push({ id: `lane:commits:${changes.repoName}`, title: changes.repoName, caption: filesChangedText(changes.files), items: [uncommittedItem(changes, taken)] });
  }
  // As the rows did: the current Area says when no repository has commits (and not when it only could not read them)
  if (news && area.data.current) {
    const problems = news.commits.filter((repo) => !repo.commits.length && repo.problem);
    const unreadable = problems.length > 0 && problems.length === news.commits.length;
    if (!news.commits.some((repo) => repo.commits.length) && !unreadable) {
      const none = commitsSince(news).none(problems.length > 0);
      repoSections.push({ id: 'lane:commits', title: '', items: [compact({ id: uniqueId('placeholder:commits', taken), type: 'placeholder', height: BOARD_SIZE.placeholder, data: { text: none } })] });
    }
  }

  // When each step was done: its tick in the plan's changes, or the newest commit that names it
  const ticked = new Map<string, number>();
  for (const change of options.changes ?? []) {
    if (change.kind !== 'step' || change.action !== 'ticked') continue;
    const at = Date.parse(change.at) || 0;
    if (at > (ticked.get(change.key) ?? 0)) ticked.set(change.key, at);
  }

  const headings = headingKeys(steps);
  const stepEntry = (step: PlanFileStep, group: StoryGroupId, state: StoryState): StoryEntry => {
    const cards = (byStep.get(step.key) ?? []).map(plan);
    const files = (area.stepFiles?.[step.key] ?? []).map((file) => workspaceFileToLaneCard(file, {
      id: stepWorkspaceFileNodeId(step.key, file.path), height: workspaceFileHeight(file.group), nowDate, stepKey: step.key, stepTitle: titleOf.get(step.key),
    }));
    const commits = [...(stepCommits.get(step.key) ?? [])].sort((a, b) => b.at - a.at);
    const items = [...cards, ...files, ...commits.map((entry) => entry.item)];
    const { label, title } = stepLabel(step.text);
    const pictureLabel = label ?? /^([A-Z]{2,}(?:-[A-Za-z]+)*):\s/.exec(title)?.[1];
    const pictures = groupPictures(items.filter(isPictureItem), pictureLabel);
    const tickAt = ticked.get(step.key);
    const commitAt = commits[0]?.at;
    const doneAt = step.done ? Math.max(tickAt ?? 0, commitAt ?? 0) || undefined : undefined;
    const fresh = items.filter(isFreshItem).length + (area.data.freshStepKey === step.key ? 1 : 0);
    const heading = step.parent ? steps.find((entry) => entry.key === step.parent) : undefined;
    const short = storyHeading(step.text);
    return {
      id: stepEntryId(step.key), group, kind: 'step', state, title, text: step.text, stepKey: step.key, done: step.done, items, pictures,
      ...(short.cut ? { headline: short.text } : {}),
      ...(label ? { label } : {}),
      ...(step.detail ? { detail: step.detail } : {}),
      ...(heading && headings.has(heading.key) ? { heading: shortStepTitle(heading.text) } : {}),
      ...(step.rev !== undefined ? { rev: step.rev } : {}),
      ...(doneAt ? { doneAt } : {}),
      ...(commits[0] ? { sha: commits[0].sha } : {}),
      meta: [...holdsText(items, pictures), doneAt ? `done ${dayText(doneAt)}` : ''].filter(Boolean).join(' · '),
      fresh,
    };
  };

  const groups: StoryGroup[] = [];
  const add = (id: StoryGroupId, title: string, entries: StoryEntry[]) => { if (entries.length > 0) groups.push({ id, title, entries }); };

  // Why this Area exists: the checkpoint's own lines, its outcome and its check
  const hasCheck = area.kind === 'checkpoint' && area.check !== undefined && !area.data.done;
  if (area.detail || area.outcome || hasCheck) {
    add('why', 'Why this Area exists', [{
      id: WHY_ENTRY, group: 'why', kind: 'why', state: 'why', title: 'Why this Area exists', items: [],
      ...(area.detail ? { detail: area.detail } : {}),
      ...(area.outcome ? { outcome: area.outcome } : {}),
      meta: [area.detail ? 'in the plan' : '', area.outcome ? 'its outcome' : '', hasCheck ? 'a check' : ''].filter(Boolean).join(' · '),
      fresh: area.data.freshCheckpointKey ? 1 : 0,
    }]);
  }

  const open = steps.filter((entry) => !entry.done);
  const leaves = open.filter((entry) => !headings.has(entry.key));
  // Now: the step someone said is being worked on, when it is in this Area. Else the first open step is next up.
  const nowStep = area.data.nowSet && area.data.focusStep ? leaves.find((entry) => entry.key === area.data.focusStep) : undefined;
  if (nowStep) add('now', 'Now', [stepEntry(nowStep, 'now', 'current')]);

  // What waits for you: the open decisions
  const waitingKeys = new Set(area.planItems?.waitingKeys ?? []);
  add('waiting', 'Waits for you', (area.planItems?.decisions ?? []).filter((decision) => waitingKeys.has(decision.key)).map((decision): StoryEntry => ({
    id: decisionEntryId(decision.key), group: 'waiting', kind: 'decision', state: 'waiting', title: plainText(decision.question), items: [],
    decision: { key: decision.key, question: decision.question, ...(decision.rev !== undefined ? { rev: decision.rev } : {}), ...(decision.suggested?.length ? { suggested: decision.suggested } : {}), ...(decision.detail ? { detail: decision.detail } : {}) },
    ...(decision.detail ? { detail: decision.detail } : {}),
    meta: decision.suggested?.length ? `${plural(decision.suggested.length, 'suggested answer', 'suggested answers')}` : 'your answer',
    fresh: area.data.freshDecisionKey === decision.key ? 1 : 0,
  })));

  const next = leaves.find((entry) => entry !== nowStep);
  const remaining = open.filter((entry) => entry !== nowStep && entry !== next);
  add('open', 'Open steps', [
    ...(next ? [stepEntry(next, 'open', 'next')] : []),
    ...remaining.map((entry) => stepEntry(entry, 'open', 'open')),
  ]);

  // Just finished: the step done last as far as the app knows, with the others done the same day; with no date at all, the last done step in plan order
  const done = steps.filter((entry) => entry.done).map((entry) => stepEntry(entry, 'earlier', 'done'));
  const dated = done.filter((entry) => entry.doneAt !== undefined).sort((a, b) => b.doneAt! - a.doneAt!);
  const finished = dated.length > 0
    ? dated.filter((entry) => sameDay(entry.doneAt!, dated[0]!.doneAt!)).slice(0, 3)
    : done.slice(-1);
  for (const entry of finished) entry.group = 'finished';
  add('finished', 'Just finished', finished);

  add('earlier', 'Done earlier', done.filter((entry) => entry.group === 'earlier'));

  // What belongs to no step: the board's cards, the Area's source documents, and the commits naming no step, per repository
  const looseCards = loose.map(plan);
  const media = looseCards.filter((item) => item.type === 'file');
  const notes = looseCards.filter((item) => item.type !== 'file');
  const docTaken = new Set<string>();
  const { isDocFresh: docFresh } = extractFreshSets(news);
  const documents: LaneCard[] = area.documents.map((doc) => compact({
    id: uniqueId(`document:${doc.id}`, docTaken), type: 'document' as const, height: BOARD_SIZE.document,
    data: {
      title: doc.title, role: doc.role, status: doc.status, summary: doc.summary, dimmed: doc.status === 'superseded', sourceId: doc.id,
      ...(doc.filename ? { filename: doc.filename } : {}), ...(doc.url ? { url: doc.url } : {}),
      fresh: docFresh(doc),
    },
  }));
  const sections: StorySection[] = [
    ...(media.length ? [{ id: 'loose:media', title: 'Pictures and files', items: media }] : []),
    ...(notes.length ? [{ id: 'loose:notes', title: 'Notes', items: notes }] : []),
    ...(documents.length ? [{ id: 'lane:documents', title: 'Documents', caption: 'Source documents', items: documents }] : []),
    ...repoSections.map((section) => ({ ...section, title: section.title ? `Commits · ${section.title}` : 'Commits' })),
  ];
  const looseItems = sections.flatMap((section) => section.items);
  if (sections.length > 0) {
    add('loose', 'Not tied to a step', [{
      id: LOOSE_ENTRY, group: 'loose', kind: 'loose', state: 'loose', title: 'Not tied to a step', items: looseItems, sections,
      meta: [...holdsText(looseItems), sections.some((section) => section.warning) ? 'could not read everything' : ''].filter(Boolean).join(' · ') || (looseItems.some((item) => item.type === 'placeholder') ? 'no new commits' : 'nothing yet'),
      fresh: looseItems.filter(isFreshItem).length,
    }]);
  }

  const entries = groups.flatMap((group) => group.entries);
  const first = (id: StoryGroupId) => groups.find((group) => group.id === id)?.entries[0]?.id;
  const arrival = first('now') ?? first('open') ?? first('finished') ?? entries[0]?.id ?? null;
  return { groups, entries, arrival };
}

/**
 * The entry that holds a place the Board names: a step (`row:step:<key>`, `<row>:step:<key>` or its key), a card, a picture
 * or document linked to a step, a commit, a source document, a decision (its key, `decision:<key>`, the Area's id or
 * `row:waiting`), a row tied to no step (`lane:*`, `loose:*`), or why the Area exists. Null for what the story does not hold.
 */
export function storyPlace(story: AreaStoryView, nodeId: string, areaId?: string): string | null {
  const entries = story.entries;
  const has = (id: string) => entries.some((entry) => entry.id === id);
  if (has(nodeId)) return nodeId;
  const stepMatch = /(?:^|:)step:(.+)$/.exec(nodeId);
  if (stepMatch && !nodeId.startsWith('wsfile:') && has(stepEntryId(stepMatch[1]!))) return stepEntryId(stepMatch[1]!);
  if (has(stepEntryId(nodeId))) return stepEntryId(nodeId);
  if (has(decisionEntryId(nodeId))) return decisionEntryId(nodeId);
  if (nodeId === 'row:waiting' || (areaId !== undefined && nodeId === areaId)) {
    const decision = entries.find((entry) => entry.kind === 'decision');
    if (decision) return decision.id;
    return has(WHY_ENTRY) ? WHY_ENTRY : null;
  }
  const holder = entries.find((entry) => entry.items.some((item) => item.id === nodeId) || entry.sections?.some((section) => section.id === nodeId));
  if (holder) return holder.id;
  if ((nodeId.startsWith('lane:') || nodeId.startsWith('loose:')) && has(LOOSE_ENTRY)) return LOOSE_ENTRY;
  return null;
}

/**
 * Reuse the previous choice when the request is unchanged. A missing entry gives way to the arrival entry, or to
 * the next waiting decision after a decision leaves.
 */
export function keptEntry(story: AreaStoryView, kept: string | null | undefined, previous?: string | null): string | null {
  const current = previous ?? kept;
  if (current && story.entries.some((entry) => entry.id === current)) return current;
  const next = current?.startsWith('decision:') ? story.entries.find((entry) => entry.kind === 'decision')?.id : undefined;
  return next ?? story.arrival;
}

/** The ids of the things the large view of `entryId` draws: what a jump, the reader and the keyboard can find there. */
export function storyDrawn(story: AreaStoryView, entryId: string | null, areaId?: string): Set<string> {
  const entry = story.entries.find((candidate) => candidate.id === entryId);
  if (!entry) return new Set();
  return new Set([entry.id, ...entry.items.map((item) => item.id), ...(entry.kind === 'decision' && areaId ? [areaId] : [])]);
}
