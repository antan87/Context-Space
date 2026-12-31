import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { PlanFileChange, PlanFileView } from '../plan/planFile.js';
import type { WhatsNewView } from '../plan/whatsNew.js';
import { buildBoardAreas } from './areas/build.js';
import type { BoardArea } from './areas/types.js';
import { groupPictures, madeInStep, leftoverHeading } from './areaStoryArtifacts.js';
import { buildBoardNav } from './boardNav.js';
import { cardPlan, type CommitData, type LaneCard } from './boardLayout.js';
import type { BoardCard } from './boardData.js';
import { LOOSE_ENTRY, WHY_ENTRY, areaStory, decisionEntryId, headingKeys, isStoryArea, keptEntry, stepEntryId, stepLabel, storyColumns, storyDrawn, storyHeading, storyPlace } from './areaStory.js';
import { setTimeFormat } from '../../lib/time.js';

const AT = '2026-11-20T10:00:00Z';
const LONG = 'DB4b: a picture or document linked to its step by id (card.add with path and step) sits on that step in its Area, a file card needs no title, and AGENTS.md tells the AIs to link files instead of writing paths on the step line';

/** A plan like the real workspace's: a checkpoint with long titles, quotes in the lines under a step, a heading, a waiting decision. */
const plan = (over: Partial<{ now: string | null; done: string[] }> = {}): PlanFileView => {
  const done = new Set(over.done ?? ['sdone1', 'sdone2', 'sdone3']);
  const steps = [
    { key: 'sdone1', text: 'DB1: the SQLite store keeps every change (abc1234, pushed)', done: true },
    { key: 'sdone2', text: 'DB2: the plan reads from the database', done: true },
    { key: 'sdone3', text: 'DB3: the CLI and MCP write through the database', done: true },
    { key: 'sopen1', text: LONG, done: false, detail: 'From you, 26 Nov: "i always dont understand where pictures and html pages or other resources belongs to what"\n\n- the card names its step\n- the step shows it' },
    { key: 'shead1', text: 'Fine tuning', done: false },
    { key: 'schild', text: 'Tune the fold', done: false, parent: 'shead1' },
    { key: 'sopen2', text: 'Delete the old rows', done: false },
  ].map((step) => ({ ...step, done: done.has(step.key) }));
  return {
    title: 'New canvas', store: 'database', file: 'PLAN.md', source: 'file', intro: '', sections: [], changes: [],
    checkpoints: [{
      key: 'cpdb', title: 'The board\'s data lives in a database the AIs understand', done: false, check: 'npm test',
      detail: 'From you, 18 Nov: "important the ai can work with the board"', outcome: 'Every AI reads and writes the board',
      steps, decisions: [{ key: 'dwhich', question: 'Which step does a file belong to?', done: false, suggested: ['Both', 'Only the README', 'Only the name'], detail: 'Holds up how pictures are named.' }],
    }],
    steps: [], decisions: [], waiting: ['dwhich'],
    now: over.now ? { key: over.now, by: 'claude', at: AT } : null,
  } as unknown as PlanFileView;
};

const picture = (n: number, step?: string): BoardCard => ({
  id: `pic${n}`, kind: 'file', title: `db4b-area-${n}.png`, path: `board-pictures/db4b-area-${n}.png`, pinned: false, archived: false,
  by: 'claude', at: AT, updatedBy: 'claude', updatedAt: AT, ...(step ? { step } : {}), area: 'checkpoint:cpdb',
});
const note = (id: string, step?: string): BoardCard => ({
  id, kind: 'note', title: id, body: 'A note', pinned: false, archived: false, by: 'user', at: AT, updatedBy: 'user', updatedAt: AT, area: 'checkpoint:cpdb', ...(step ? { step } : {}),
});

const news = (commits: Array<{ sha: string; at: string; steps?: string[] }>): WhatsNewView => ({
  reader: 'user', at: AT, from: AT, basis: 'last-look', empty: false, problems: [],
  plan: { items: [], more: 0 }, documents: { items: [], more: 0 }, knowledge: { items: [], more: 0 },
  commits: [{ repo: 'NexusFlow', commits: commits.map((c) => ({ sha: c.sha.padEnd(40, '0'), author: 'Anton', subject: `feat: ${c.sha}`, at: c.at, ...(c.steps ? { steps: c.steps } : {}) })), more: 0 }],
} as unknown as WhatsNewView);

function areaOf(options: { plan?: PlanFileView; cards?: BoardCard[]; news?: WhatsNewView } = {}): BoardArea {
  const areas = buildBoardAreas({ plan: options.plan ?? plan(), news: options.news, board: { revision: 1, positions: {}, links: [], cards: options.cards ?? [] }, now: Date.parse(AT) });
  return areas.find((area) => area.id === 'checkpoint:cpdb')!;
}
const ticked = (key: string, at: string): PlanFileChange => ({ at, by: 'claude', action: 'ticked', kind: 'step', key, text: key });

beforeAll(() => setTimeFormat({ date: 'dmy' }));
afterAll(() => setTimeFormat({ date: 'auto' }));

describe('the story of an Area', () => {
  it('reads top down: why, what waits, open steps, just finished, done earlier, and what belongs to no step', () => {
    const story = areaStory(areaOf({ cards: [note('loose')] }));
    expect(story.groups.map((group) => [group.title, group.entries.map((entry) => entry.id)])).toEqual([
      ['About this card', [WHY_ENTRY]],
      ['Waits for you', ['decision:dwhich']],
      ['Open steps', ['row:step:sopen1', 'row:step:shead1', 'row:step:schild', 'row:step:sopen2']],
      ['Just finished', ['row:step:sdone3']],
      ['Done earlier', ['row:step:sdone1', 'row:step:sdone2']],
      ['Not tied to a step', [LOOSE_ENTRY]],
    ]);
    const why = story.entries[0]!;
    expect(why).toMatchObject({ detail: 'From you, 18 Nov: "important the ai can work with the board"', outcome: 'Every AI reads and writes the board' });
  });

  it('puts Now first when a step of this Area is being worked on, with the next open step after it', () => {
    const story = areaStory(areaOf({ plan: plan({ now: 'sopen2' }) }));
    expect(story.groups.map((group) => group.title)).toEqual(['About this card', 'Now', 'Waits for you', 'Open steps', 'Just finished', 'Done earlier']);
    expect(story.groups.find((group) => group.id === 'now')!.entries.map((entry) => entry.id)).toEqual(['row:step:sopen2']);
    expect(story.groups.find((group) => group.title === 'Open steps')!.entries.map((entry) => entry.id)).toEqual(['row:step:sopen1', 'row:step:shead1', 'row:step:schild']);
    expect(story.arrival).toBe('row:step:sopen2');
  });

  it('arrives on Now, else the next open step, else Just finished, else the first entry', () => {
    expect(areaStory(areaOf({ plan: plan({ now: 'sopen1' }) })).arrival).toBe('row:step:sopen1');
    expect(areaStory(areaOf()).arrival).toBe('row:step:sopen1');
    expect(areaStory(areaOf({ plan: plan({ done: [] }) })).arrival).toBe('row:step:sdone1');
    const allDoneNoOpen = plan({ done: ['sdone1', 'sdone2', 'sdone3', 'sopen1', 'shead1', 'schild', 'sopen2'] });
    expect(areaStory(areaOf({ plan: allDoneNoOpen })).arrival).toBe('row:step:sopen2');
    const bare = { ...plan({ done: [] }), checkpoints: [{ ...plan().checkpoints[0]!, steps: [], decisions: [], detail: undefined, outcome: undefined, check: undefined }], waiting: [] } as unknown as PlanFileView;
    const story = areaStory(areaOf({ plan: bare, cards: [note('only')] }));
    expect(story.arrival).toBe(LOOSE_ENTRY);
  });

  it('knows what was just finished from the plan\'s ticks and from commits naming the step, with the others done that day', () => {
    const changes = [ticked('sdone1', '2026-11-26T09:00:00Z'), ticked('sdone2', '2026-11-26T15:00:00Z'), ticked('sdone3', '2026-11-20T09:00:00Z')];
    const story = areaStory(areaOf(), { changes });
    expect(story.groups.find((group) => group.id === 'finished')!.entries.map((entry) => entry.id)).toEqual(['row:step:sdone2', 'row:step:sdone1']);
    expect(story.entries.find((entry) => entry.id === 'row:step:sdone2')!.meta).toBe('done 26 Nov');
    // A commit naming a step is the newer fact
    const withCommit = areaStory(areaOf({ news: news([{ sha: 'feed123', at: '2026-11-27T12:00:00Z', steps: ['sdone3'] }]) }), { changes });
    expect(withCommit.groups.find((group) => group.id === 'finished')!.entries.map((entry) => entry.id)).toEqual(['row:step:sdone3']);
    expect(withCommit.entries.find((entry) => entry.id === 'row:step:sdone3')).toMatchObject({ sha: 'feed123', meta: '1 commit · done 27 Nov' });
  });

  it('puts a commit naming a step on that step, and the other commits per repository with what is tied to no step', () => {
    const story = areaStory(areaOf({ news: news([{ sha: 'aaa1111', at: AT, steps: ['sopen1'] }, { sha: 'bbb2222', at: AT }]) }));
    const step = story.entries.find((entry) => entry.id === 'row:step:sopen1')!;
    expect(step.items.filter((item) => item.type === 'commit').map((item) => (item.data as { sha: string }).sha)).toEqual(['aaa1111']);
    const loose = story.entries.find((entry) => entry.id === LOOSE_ENTRY)!;
    expect(loose.sections!.map((section) => section.title)).toEqual(['Commits · NexusFlow']);
    expect(loose.items.map((item) => (item.data as { sha: string }).sha)).toEqual(['bbb2222']);
  });

  it('holds a step\'s pictures, notes and lines, says what it holds in one line, and shows no entry tied to no step when nothing is', () => {
    const cards = [1, 2, 3, 4, 5, 6, 7].map((n) => picture(n, 'sopen1')).concat(note('n1', 'sopen1'));
    const story = areaStory(areaOf({ cards }));
    const step = story.entries.find((entry) => entry.id === 'row:step:sopen1')!;
    expect(step.items.map((item) => item.id)).toEqual(expect.arrayContaining(['pic1', 'pic7', 'n1']));
    expect(step.items.filter((item) => (item.data as { group?: string }).group === 'pictures')).toHaveLength(7);
    expect(step.meta).toBe('7 things shown · 7 pictures · 1 note');
    expect(step.detail).toContain('"i always dont understand where pictures');
    expect(story.entries.some((entry) => entry.id === LOOSE_ENTRY)).toBe(false);
  });

  it('keeps the whole long title with its short code, and says a heading quietly on the steps under it', () => {
    const story = areaStory(areaOf());
    const step = story.entries.find((entry) => entry.id === 'row:step:sopen1')!;
    expect(step.label).toBe('DB4b');
    expect(step.title).toBe(LONG.replace('DB4b: a', 'A'));
    expect(step.title.length).toBeGreaterThan(150);
    expect(story.entries.find((entry) => entry.id === 'row:step:schild')!.heading).toBe('Fine tuning');
    expect(stepLabel('DB1: the SQLite store keeps every change (abc1234, pushed)')).toEqual({ label: 'DB1', title: 'The SQLite store keeps every change' });
    expect(stepLabel('**Slice A: Purge clutter**')).toEqual({ title: 'Slice A: Purge clutter' });
    expect(stepLabel('**End-User Tester Audit & Co-Working Polish**:')).toEqual({ title: 'End-User Tester Audit & Co-Working Polish' });
  });

  it('marks a step new when one of its things is, or its plan line changed', () => {
    const fresh = { ...picture(1, 'sopen2'), at: new Date().toISOString(), updatedAt: new Date().toISOString() };
    const story = areaStory(areaOf({ cards: [fresh] }), { now: Date.now() });
    expect(story.entries.find((entry) => entry.id === 'row:step:sopen2')!.fresh).toBe(1);
    expect(story.entries.find((entry) => entry.id === 'row:step:sopen1')!.fresh).toBe(0);
  });

  it('never calls a heading Next up or Now: the first open step under it is next, and the heading stays in plan order', () => {
    const headingFirst = plan({ done: ['sdone1', 'sdone2', 'sdone3', 'sopen1'] });
    const story = areaStory(areaOf({ plan: headingFirst }));
    expect(story.groups.find((group) => group.title === 'Open steps')!.entries.map((entry) => entry.id)).toEqual(['row:step:schild', 'row:step:shead1', 'row:step:sopen2']);
    expect(areaStory(areaOf({ plan: plan({ now: 'shead1' }) })).groups.some((group) => group.id === 'now')).toBe(false);
  });

  it('is only for the Areas of the plan', () => {
    expect(isStoryArea({ kind: 'checkpoint' })).toBe(true);
    expect(isStoryArea({ kind: 'plan' })).toBe(true);
    expect(isStoryArea({ kind: 'files' })).toBe(false);
    expect(isStoryArea({ kind: 'questions' })).toBe(false);
    expect(isStoryArea({ kind: 'work' })).toBe(false);
  });
});

describe('where a place the Board names is in the story', () => {
  const story = areaStory(areaOf({ cards: [picture(1, 'sopen1'), note('loose')], news: news([{ sha: 'aaa1111', at: AT, steps: ['sdone1'] }, { sha: 'bbb2222', at: AT }]) }));
  it.each([
    ['row:step:sopen1', 'row:step:sopen1'],
    ['row:done:step:sdone2', 'row:step:sdone2'],
    ['row:more-steps:step:sopen2', 'row:step:sopen2'],
    ['sopen2', 'row:step:sopen2'],
    ['pic1', 'row:step:sopen1'],
    ['loose', LOOSE_ENTRY],
    ['lane:board', LOOSE_ENTRY],
    ['lane:documents', LOOSE_ENTRY],
    ['dwhich', 'decision:dwhich'],
    ['row:waiting', 'decision:dwhich'],
    ['checkpoint:cpdb', 'decision:dwhich'],
    ['row:why', WHY_ENTRY],
  ])('%s is in %s', (nodeId, entry) => {
    expect(storyPlace(story, nodeId, 'checkpoint:cpdb')).toBe(entry);
  });
  it('finds a commit by its node id, on its step or tied to no step, and nothing for what the story does not hold', () => {
    const commitOn = story.entries.find((entry) => entry.id === 'row:step:sdone1')!.items.find((item) => item.type === 'commit')!;
    expect(storyPlace(story, commitOn.id)).toBe('row:step:sdone1');
    const other = story.entries.find((entry) => entry.id === LOOSE_ENTRY)!.items.find((item) => item.type === 'commit')!;
    expect(storyPlace(story, other.id)).toBe(LOOSE_ENTRY);
    expect(storyPlace(story, 'nothing-here')).toBeNull();
    expect(storyDrawn(story, 'row:step:sopen1')).toEqual(new Set(['row:step:sopen1', 'pic1']));
    expect(storyDrawn(story, decisionEntryId('dwhich'), 'checkpoint:cpdb').has('checkpoint:cpdb')).toBe(true);
    expect(stepEntryId('x')).toBe('row:step:x');
  });
});

describe('the entry kept', () => {
  it('is the one asked for while the story has it; a decision that left gives its place to the next that waits, anything else to the arrival', () => {
    const story = areaStory(areaOf());
    expect(keptEntry(story, 'row:step:sopen2')).toBe('row:step:sopen2');
    expect(keptEntry(story, null)).toBe(story.arrival);
    expect(keptEntry(story, 'row:step:gone')).toBe(story.arrival);
    expect(keptEntry(story, 'decision:answered')).toBe('decision:dwhich');
    const none = areaStory(areaOf({ plan: { ...plan(), waiting: [] } as PlanFileView }));
    expect(keptEntry(none, 'decision:dwhich')).toBe(none.arrival);
  });
});

describe('the width', () => {
  it('shows the list beside one step from 860 px (a 1280 px window on the Board), and takes turns below it (1100 px, Split)', () => {
    expect(storyColumns(1300)).toBe(2);
    expect(storyColumns(886)).toBe(2);
    expect(storyColumns(860)).toBe(2);
    expect(storyColumns(859)).toBe(1);
    expect(storyColumns(708)).toBe(1);
    expect(storyColumns(500)).toBe(1);
  });
});

describe('headings', () => {
  it('are the open steps with open steps under them', () => {
    expect(headingKeys([
      { key: 'a', text: 'A', done: false },
      { key: 'b', text: 'B', done: false, parent: 'a' },
      { key: 'c', text: 'C', done: false },
      { key: 'd', text: 'D', done: true, parent: 'c' },
    ])).toEqual(new Set(['a']));
  });
});

// AS1 fix 1 (C1): the large heading is short; the step's whole words follow under it in "In the plan"
describe('storyHeading: the large heading of a step, short, from real step texts of the plan', () => {
  // As PLAN.md writes them (the scratch copy of the workspace, 29 Nov)
  const DB_NEW = 'DB-new: a new workspace starts on the database (from you, 26 Nov: "all new workspaces should be db but old ones should be able to migrate or do we have that functionaility if not skip it for old worspaces"). Checked 26 Nov: creating a workspace does not touch the database today, and the app has no button to move an old one (its "Migrate to ContextSpace" button is the older NexusFlow-to-ContextSpace upgrade). Old workspaces stay on files unless someone runs `ctxspace plan migrate`; no app button for them, as you said. So DB6 must keep the file code that old workspaces still use. Built: `8c03539`, pushed, 28 Nov [details](design/evidence/dbnew-new-workspace-on-database-2026-11-28/README.md)';
  const WHAT_BELONGS = 'What belongs to what (Fable\'s review): the AI adds a `Plan-Step: <id>` trailer when it commits, the database links commits, pull requests and documents to a step by id, and the commit list and the Board\'s commit rows show the step from that link instead of guessing from words. DB4a (commits) first, then DB4b (documents, pictures, pull requests). Packet: `design/packets/db4a-commit-names-its-step.md`';
  const DC2B = 'DC2b on the Board too: pressing a card opens it at a size you can read, and the mouse wheel scrolls it straight away, without enlarging it or clicking into it first';
  const DC2B_READING = 'DC2b, reading a document: HTML comments (`<!-- … -->`) are hidden instead of shown as text, and a table stays readable (it scrolls sideways instead of breaking words into letters, as AGENTS.md\'s Repos table does in the side preview)';
  const W3 = 'W3 With many questions at once the first screen stays honest. About 5 or more question Areas on a stage about 470 to 700 px wide push rows and the fold below the stage with nothing saying so';
  const DC4 = 'DC4: Drafts survive a reload or closing the app, or it asks first';
  const heading = storyHeading;

  it('cuts at the first aside: DB-new and "What belongs to what"', () => {
    expect(heading(DB_NEW)).toEqual({ text: 'A new workspace starts on the database', cut: true });
    expect(heading(WHAT_BELONGS)).toEqual({ text: 'What belongs to what', cut: true });
  });
  it('cuts at a ": " after a lead of a few words, never after a one-word code', () => {
    expect(heading(DC2B)).toEqual({ text: 'DC2b on the Board too', cut: true });
    expect(heading(DC2B_READING)).toEqual({ text: 'DC2b, reading a document', cut: true });
    expect(stepLabel(DB_NEW).label).toBe('DB-new');
  });
  it('cuts at the end of the first sentence', () => {
    expect(heading(W3)).toEqual({ text: 'W3 With many questions at once the first screen stays honest', cut: true });
  });
  it('keeps a short title whole, with its code beside it', () => {
    expect(stepLabel(DC4).label).toBe('DC4');
    expect(heading(DC4)).toEqual({ text: 'Drafts survive a reload or closing the app, or it asks first', cut: false });
    expect(storyHeading('Keep the title on one line.')).toEqual({ text: 'Keep the title on one line', cut: false });
  });
  it('cuts a long title with no break at whole words, at most about 120 characters, then "…"', () => {
    const long = 'Every card the AI makes and every card a person makes keeps its place and its size and its colour and its links and its history across every reload and every machine and every user';
    const { text, cut } = storyHeading(long);
    expect(cut).toBe(true);
    expect(text.length).toBeLessThanOrEqual(121);
    expect(text.endsWith('…')).toBe(true);
    expect(long.startsWith(text.slice(0, -1))).toBe(true);
    expect(long.charAt(text.length - 1)).toBe(' ');
  });
});

// AS1 fix 2 (F5): a heading is never cut inside a code span or a link's words
describe('storyHeading keeps code and link words whole', () => {
  it('does not break at the " (" inside a code span', () => {
    const raw = 'Ship it with `npm run build (production)` and check the size of the bundle on the release page';
    expect(storyHeading(raw)).toEqual({ text: 'Ship it with npm run build (production) and check the size of the bundle on the release page', cut: false });
  });
  it('does not break at the " (" inside a link\'s words', () => {
    const raw = 'Read the guide [a long (b) c](docs/a.md) first. Then write the export';
    expect(storyHeading(raw)).toEqual({ text: 'Read the guide a long (b) c first', cut: true });
  });
  it('keeps the first span whole even when it exceeds the word limit', () => {
    const command = `npm run build ${'--workspace=release '.repeat(6).trimEnd()}`;
    expect(storyHeading(`\`${command}\` and check the bundle`)).toEqual({ text: `${command}…`, cut: true });
  });
});

// AS1 fix 2 (F2): each waiting question in the Board index opens its own decision in the story
describe('the Board index and a story with two waiting questions', () => {
  it('sends each question to its own decision entry', () => {
    const two = plan();
    two.checkpoints[0]!.decisions.push({ key: 'dscope', question: 'What scope?', done: false, suggested: ['All', 'Some'] });
    two.waiting.push('dscope');
    const area = areaOf({ plan: two });
    const items = buildBoardNav([area], { mode: 'category' }).flatMap((section) => section.items).filter((item) => item.category === 'waiting');
    expect(items.map((item) => item.title)).toEqual(['Which step does a file belong to?', 'What scope?']);
    const story = areaStory(area);
    expect(items.map((item) => storyPlace(story, item.nodeId!, area.id))).toEqual([decisionEntryId('dwhich'), decisionEntryId('dscope')]);
  });
});

it('keeps the arrival step when Now changes and keeps its replacement after deletion', () => {
  const first = areaStory(areaOf({ plan: plan({ now: 'sopen1' }) }));
  const second = areaStory(areaOf({ plan: plan({ now: 'sopen2' }) }));
  const selected = keptEntry(first, null);
  expect(selected).toBe(stepEntryId('sopen1'));
  expect(second.arrival).toBe(stepEntryId('sopen2'));
  expect(keptEntry(second, null, selected)).toBe(selected);

  const deleted = plan({ now: 'sopen2' });
  const checkpoint = deleted.checkpoints[0]!;
  checkpoint.steps = checkpoint.steps.filter((item) => item.key !== 'sopen1');
  const replacement = keptEntry(areaStory(areaOf({ plan: deleted })), null, selected);
  expect(replacement).toBe(stepEntryId('sopen2'));
  expect(keptEntry(first, null, replacement)).toBe(replacement);
});


const pictureItem = (path: string, title = path, description?: string, id = path): LaneCard =>
  cardPlan({ ...picture(1), id, title, path, description }, Date.parse(AT));

describe('step picture tiles', () => {
  it('groups real names by folder and remaining tokens, with size tokens anywhere', () => {
    const items = [
      'n2-1100-split-dark.png', 'n2-1280-board-light.png',
      'area-view-1280-dark.png', 'area-view-1280-light.png',
      'as-card-pane-420-light.png', 'as-card-1280x800-split-dark.png',
      'cm-commits-pane-420-dark.png', 'd1-1100-split-light-long.png', 'ft1-1440-board-light.png',
      'other/as-card-420-pane-dark.png',
    ].map((file) => pictureItem(file));
    const tiles = groupPictures(items);
    expect(tiles.map((tile) => tile.variants.map((variant) => variant.label))).toEqual([
      ['1100 Split · dark', '1280 Board · light'], ['1280 · dark', '1280 · light'],
      ['420 pane · light', '1280×800 Split · dark'], ['420 pane · dark'], ['1100 Split · light'], ['1440 Board · light'], ['420 pane · dark'],
    ]);
    expect(tiles.slice(0, 5).map((tile) => tile.title)).toEqual(['Picture', 'Area view', 'As card', 'Cm commits', 'Long']);
  });

  it('uses a place in a code-only heading only when all variants share it', () => {
    const tiles = groupPictures([
      'dc1-pane-420-dark.png', 'dc1-split-1100-dark.png', 'dc1-split-1280-dark.png',
      'ft1-420-pane-dark.png', 'ft1-420-pane-light.png',
    ].map((file) => pictureItem(`board-pictures/${file}`)), 'DC1');
    expect(tiles.map((tile) => [tile.title, tile.variants.map((variant) => variant.label)])).toEqual([
      ['Picture', ['420 pane · dark', '1100 Split · dark', '1280 Split · dark']],
      ['Picture · 420 pane', ['420 pane · dark', '420 pane · light']],
    ]);
  });

  it('keeps extras, odd names, singleton labels, and original ids for duplicate paths', () => {
    const tiles = groupPictures([
      pictureItem('dc2-editing-1440-board-light.png'),
      pictureItem('dc2-editing-1280-split-dark-step.png'),
      pictureItem('dc2-editing-1100-split-light-long.png'),
      pictureItem('odd_notes.png'),
      pictureItem('odd_notes.jpg'),
      pictureItem('./dc2-editing-1440-board-light.png', undefined, undefined, 'alias'),
    ]);
    expect(tiles.map((tile) => tile.title)).toEqual(['Editing', 'Editing step', 'Editing long', 'Odd notes', 'Odd notes']);
    expect(tiles[0]!.variants[0]).toMatchObject({ ids: ['dc2-editing-1440-board-light.png', 'alias'], label: '1440 Board · light' });
    expect(tiles.at(-1)!.variants[0]!.label).toBeUndefined();
  });

  it('chooses a written title before any description, then a description lead before the filename', () => {
    const items = [
      pictureItem('dc2-editing-1440-board-light.png', 'dc2-editing-1440-board-light.png', 'Editing in place: save with Ctrl+S'),
      pictureItem('dc2-editing-1280-split-dark.png', 'Write and preview'),
      pictureItem('dc2-conflict-1100-split-light.png', undefined, 'In step: edit documents'),
      pictureItem('dbnew-new-workspace-1280-split-dark.png', 'dbnew-new-workspace-1280-split-dark', '**A brand-new workspace**, made through the app: it uses the database.'),
    ];
    expect(groupPictures(items).map((tile) => tile.title)).toEqual(['Write and preview', 'Conflict', 'A brand-new workspace, made through the app']);
  });

  it('uses the subject of the real AS1 descriptions instead of their size', () => {
    const tiles = groupPictures([
      pictureItem('board-pictures/as1-docs-1100-split-dark-step.png', undefined, "At 1100 Split, dark: DC2b alone, with Work on this now, Ask about this and the user's quote in full"),
      pictureItem('board-pictures/as1-db-1280-split-light-step.png', undefined, 'At 1280 Split, light: one step alone with "All steps" above it, its words, document and commit on the first screen'),
      pictureItem('board-pictures/as1-db-1440-board-dark.png', undefined, 'An Area as a story at 1440 Board, dark: the steps in groups on the left, DB-new large on the right with its whole words, its picture and documents'),
    ], 'AS1');
    expect(tiles.map((tile) => tile.title)).toEqual(['DC2b alone', 'One step alone with "All steps" above it', 'An Area as a story']);
  });

  it('keeps the subjects of the real DB4b titles and descriptions across sizes', () => {
    const board = pictureItem('board-pictures/db4b-area-1440-board-dark.png', undefined, 'The DB4 Area at 1440 Board dark');
    const split = pictureItem('board-pictures/db4b-area-1280-split-light.png', undefined, 'The picture under its step in the DB4 Area (1280 Split light)');
    const reader = pictureItem('board-pictures/db4b-reader-1100-split-dark.png', undefined, 'Opened: the picture with "In step: …" (1100 Split dark)');
    expect(groupPictures([board, split, reader], 'DB4b').map((tile) => tile.title)).toEqual(['The DB4 Area', 'The picture with "In step: …"']);
    expect(groupPictures([split], 'DB4b')[0]?.title).toBe('The picture under its step in the DB4 Area');
    expect(groupPictures([
      pictureItem('db4b-area-1440-board-dark.png', 'The DB4 Area at 1440 Board dark'),
      pictureItem('db4b-overview-1440-board-dark.png', 'The overview, dark'),
      pictureItem('db4b-outline-1440-board-dark.png', 'At 1440 Board, dark'),
      pictureItem('db4b-actions-1440-board-dark.png', undefined, 'In Board: you can open any document from the list and return to the same step with Escape'),
      pictureItem('db4b-note-1440-board-dark.png', 'At 1440 Board: the note popup'),
    ], 'DB4b').map((tile) => tile.title)).toEqual(['The DB4 Area', 'The overview', 'Outline', 'You can open any document from the list and return to the…', 'The note popup']);
  });

  it('keeps repeated size tokens in the identities of the PX1 and live pictures', () => {
    const tiles = groupPictures([
      'px1-doc-picture-opened-1440-board-dark.png',
      'px1-board-doc-picture-opened-1440-board-dark.png',
      'live-board-full-mode.png', 'live-terminal-full-mode.png',
      'dc2-1440-1280-dark-light.png',
    ].map((path) => pictureItem(path)));
    expect(tiles.map((tile) => [tile.title, tile.variants.map((variant) => variant.label)])).toEqual([
      ['Doc picture opened', ['1440 Board · dark']],
      ['Doc picture opened board', ['1440 Board · dark']],
      ['Live full mode', ['Board']], ['Live full mode', ['Terminal']],
      ['1280 light', ['1440 · dark']],
    ]);
  });

  it('separates different files that would otherwise have identical chips and keeps aliases together', () => {
    const first = 'dc2-editor-1440-board-dark.png';
    const second = 'dc2-1440-board-dark-editor.png';
    const third = 'dc2-editor-1280-split-light.png';
    const tiles = groupPictures([pictureItem(first), pictureItem(second), pictureItem(third), pictureItem(second, undefined, undefined, 'alias')]);
    expect(tiles.map((tile) => tile.variants.map(({ path, label, ids }) => [path, label, ids]))).toEqual([
      [[first, '1440 Board · dark', [first]], [third, '1280 Split · light', [third]]],
      [[second, '1440 Board · dark', [second, 'alias']]],
    ]);
    expect(new Set(tiles.map((tile) => tile.key)).size).toBe(2);
  });

  it('strips the step label and leading slice codes before humanizing the identity', () => {
    expect(groupPictures([
      pictureItem('dbai-connected-1440-board-dark.png'),
      pictureItem('db-ai-app-1440-board-dark.png'),
      pictureItem('db4b-dc1-1280-split-dark.png'),
      pictureItem('n2-1440-board-dark.png'),
      pictureItem('ft1-420-pane-dark.png'),
      pictureItem('p1-1280-dark.png'),
      pictureItem('ux1-light.png'),
      pictureItem('part29a-reader-1440-board-dark.png'),
    ], 'DB-AI-app').map((tile) => tile.title)).toEqual([
      'Connected', 'Picture · 1440 Board', 'Picture · 1280 Split', 'Picture · 1440 Board',
      'Picture · 420 pane', 'Picture · 1280', 'Picture', 'Reader',
    ]);
    expect(groupPictures([pictureItem('rm-knowledge-link-1440-board-light.png')], 'RM')[0]?.title).toBe('Knowledge link');
  });
});

describe('what a step made', () => {
  const packet = 'design/packets/dbnew.md';
  const evidence = 'design/evidence/dbnew';
  const paths = [packet, `${evidence}/README.md`, `${evidence}/review10.md`, `${evidence}/review2.md`, `${evidence}/review1.md`,
    `${evidence}/review3-prompt.md`, `${evidence}/nested/review4.md`, 'design/mocks/db.html', 'design/plans/fine-tuning.md'];
  const files = paths.map((path) => ({ path, modifiedAt: AT, size: 200 }));
  const markdown = '## DB-new leftovers (28 Nov)\n- Keep the old workspaces on files';

  it('combines all sources, preferring linked cards and folding only review results in numerical order', () => {
    const input = plan();
    const named = input.checkpoints[0]!.steps.find((step) => step.key === 'sopen1')!;
    named.text = `DB-new: Create a workspace. [details](${evidence}/README.md) Packet: \`${packet}\`.`;
    const linked = [
      { ...pictureItem('design/mocks/db.html', 'Workspace mock', undefined, 'mock'), data: { ...pictureItem('design/mocks/db.html', 'Workspace mock').data, step: named.key } },
    ];
    const commits = news([{ sha: 'abc7890', at: AT, steps: [named.key] }]);
    const area = buildBoardAreas({ plan: input, news: commits, workspaceFiles: files,
      board: { revision: 1, positions: {}, links: [], cards: [{ ...picture(1, named.key), path: packet, title: 'Build the workspace', id: 'linked-packet' }] } })
      .find((candidate) => candidate.id === 'checkpoint:cpdb')!;
    const entry = areaStory(area).entries.find((candidate) => candidate.stepKey === named.key)!;
    const rows = madeInStep({ ...entry, items: [...entry.items, ...linked] }, files, markdown);
    expect(rows.map((row) => [row.kind, row.name])).toEqual([
      ['Commit', 'abc7890 feat: abc7890'], ['Packet', 'Build the workspace'], ['Evidence', 'README.md'],
      ['Reviews', 'Reviews'], ['Mock', 'Workspace mock'], ['Left for later', 'DB-new leftovers'],
    ]);
    expect(rows.find((row) => row.kind === 'Packet')?.targets[0]?.target.card).toBe('linked-packet');
    expect(rows.find((row) => row.kind === 'Reviews')?.targets.map(({ target }) => target.path)).toEqual([
      `${evidence}/review1.md`, `${evidence}/review2.md`, `${evidence}/review10.md`,
    ]);
    expect(rows.at(-1)?.targets[0]?.target.heading).toBe('DB-new leftovers (28 Nov)');
  });

  it('finds the README from another evidence link and retains aliases without repeating files or commits', () => {
    const base = areaStory(areaOf({ news: news([{ sha: 'abc7890', at: AT, steps: ['sopen1'] }]) })).entries.find((entry) => entry.stepKey === 'sopen1')!;
    const commit = base.items[0]!;
    const pictured = 'board-pictures/dc2-preview-1280-split-dark.png';
    const commitOnly = 'board-pictures/review-summary.png';
    const withPreview = { ...commit, data: { ...(commit.data as CommitData), pictures: [{ path: pictured }, { path: commitOnly }] } };
    const items = [
      pictureItem(pictured),
      pictureItem(`${evidence}/review2.md`, 'Review notes', undefined, 'review'),
      pictureItem(packet, 'Build packet', undefined, 'packet'),
      pictureItem(`./${packet}`, undefined, undefined, 'packet-alias'),
      withPreview, { ...withPreview, id: `${commit.id}#2` },
    ];
    const rows = madeInStep({ ...base, text: `[details](${evidence}/review2.md)`, items }, files);
    expect(rows.map((row) => row.kind)).toEqual(['Commit', 'Packet', 'Evidence', 'Reviews']);
    expect(rows[0]?.targets[0]?.ids).toEqual([commit.id, `${commit.id}#2`]);
    expect(rows[0]?.pictures).toEqual([{ path: commitOnly }]);
    expect(rows[1]?.targets[0]?.ids).toEqual(['packet', 'packet-alias']);
    expect(rows[3]?.targets[1]?.ids).toContain('review');
  });

  it('does not claim a linked older picture’s evidence or reviews', () => {
    const old = 'design/evidence/as1-area-story-step-list-2026-11-29';
    const base = areaStory(areaOf()).entries.find((entry) => entry.stepKey === 'sopen1')!;
    const reference = `${old}/pictures/as1-db-1440-board-dark.png`;
    const files = [`${old}/README.md`, `${old}/review1.md`, `${old}/review2.md`].map((path) => ({ path, modifiedAt: AT, size: 1 }));
    expect(madeInStep({ ...base, text: `AS2: tiles. Before: [details](${reference})`, items: [pictureItem(reference)] }, files)).toEqual([]);
  });

  it('keeps each date together in the Made row metadata', () => {
    const base = areaStory(areaOf()).entries.find((entry) => entry.stepKey === 'sopen1')!;
    const readme = `${evidence}/README.md`;
    const rows = madeInStep({ ...base, items: [pictureItem(readme)] }, [{ path: readme, modifiedAt: '2026-11-28T12:00:00Z' }], '## DB4b leftovers (28 Nov 2026)');
    expect(rows.map((row) => row.meta)).toEqual([`${evidence} · 28\u00a0Nov`, 'design/plans · 28\u00a0Nov\u00a02026']);
  });

  it('requires an exact leftovers heading outside fences and a successful read', () => {
    expect(leftoverHeading('DB', markdown)).toBeUndefined();
    expect(leftoverHeading('DB-new', '~~~md\n' + markdown + '\n~~~')).toBeUndefined();
    expect(leftoverHeading('DB-new', '\n- DB-new leftovers (28 Nov)')).toBeUndefined();
    expect(leftoverHeading('DB-new', undefined)).toBeUndefined();
    expect(leftoverHeading('DB-new', markdown)).toEqual({ title: 'DB-new leftovers (28 Nov)', date: '28 Nov' });
  });

  it('matches a loaded commit only by an unambiguous short or full SHA on the step line, with trailers taking priority', () => {
    const input = plan();
    const [first, second, third, fourth, fifth] = input.checkpoints[0]!.steps;
    first!.text = 'DC2: Add documents (`63491df`, pushed, 26 Nov)';
    second!.text = 'DC1: Preview (`ace123400`, pushed)';
    third!.text = 'DC3: Publish (`badcafe`, pushed)';
    fourth!.text += ' (`aabbccd`, pushed)';
    fifth!.detail = 'Built `beef000`';
    const commits = news([
      { sha: '63491df', at: AT }, { sha: 'ace1234', at: AT },
      { sha: 'badcafe1', at: AT }, { sha: 'badcafe2', at: AT },
      { sha: 'aabbccd', at: AT, steps: [fifth!.key] }, { sha: 'beef000', at: AT },
    ]);
    const story = areaStory(areaOf({ plan: input, news: commits }));
    expect(story.entries.filter((entry) => entry.kind === 'step' && entry.sha).map((entry) => [entry.stepKey, entry.sha]).sort())
      .toEqual([[first!.key, '63491df'], [fifth!.key, 'aabbccd']]);
    const dc2 = story.entries.find((entry) => entry.stepKey === first!.key)!;
    expect(madeInStep(dc2, [])[0]?.meta).toBe('NexusFlow · pushed 26\u00a0Nov');
  });
});
