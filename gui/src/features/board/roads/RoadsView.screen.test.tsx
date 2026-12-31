import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { RoadGoal, RoadHeld, RoadStep, RoadSurprise, RoadsView as Roads } from '../../../../../src/shared/roads.js';
import { checkpoint, decision, planFile, step as planStep, whatsNew } from '../../../../e2e/planData.ts';
import { answerRequests, Refusal, show, type ScreenRequest } from '../../../test-support/screen.js';
import { BoardSection } from '../BoardSection.js';
import { roadsKey } from '../../../lib/requests/roadsKey.js';
import { RoadsView } from './RoadsView.js';

const NOW = new Date(2026, 11, 24, 12).getTime();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const done = (id: string, hours: number, over: Partial<RoadStep> = {}): RoadStep => ({ id, title: `Step ${id}`, at: ago(hours), by: 'claude', origin: 'plan', ...over });
const goal = (id: string, over: Partial<RoadGoal> = {}): RoadGoal => ({ id, title: `Goal ${id}`, done: false, finished: [done(`${id}1`, 90)], finishedBefore: 1, next: [{ id: `${id}9`, title: `Next in ${id}` }], loose: 0, ...over });
const dropped = (id: string, goalId: string, hours: number, over: Partial<RoadSurprise> = {}): RoadSurprise => ({ id, kind: 'dropped', size: 'big', goal: goalId, at: ago(hours), by: 'claude', items: [{ id: `${id}s`, title: `Lost step ${id}` }], back: 'restore', ...over });
const roads = (goals: RoadGoal[], surprises: RoadSurprise[] = [], over: Partial<Roads> = {}): Roads => ({ dbId: 'db', revision: 1, from: ago(168), to: new Date(NOW).toISOString(), goals, surprises, known: [], quiet: { open: 0, done: 0 }, held: [], askFirst: { on: [], week: { dropped: 1, rewritten: 0, moved: 2, added: 11 } }, ...over });
const wants = (id: string, goalId: string, over: Partial<RoadHeld> = {}): RoadHeld => ({ id, by: 'claude', at: ago(1), goal: goalId, asks: [{ kind: 'dropped', id: `${id}s`, title: `Doubtful step ${id}` }], why: `Reason ${id}`, ...over });

const headline = page.getByRole('heading', { level: 2 });
const panel = page.getByTestId('surprise-panel');
let client: ReturnType<typeof show>;
let sent: Array<Pick<ScreenRequest, 'path' | 'body'>>;
beforeEach(() => { sent = []; });

/** A Board on a plan with these roads. Answering a surprise takes it off, as the server would. */
function showBoard(first: Roads, refuse?: Refusal, recent?: () => object, more: Parameters<typeof answerRequests>[0] = {}, width?: number) {
  let now = first;
  const answer = ({ path, body }: ScreenRequest) => {
    sent.push({ path: path.split('/').pop()!, body });
    if (refuse) return refuse;
    if (path.endsWith('/unknown')) return { roads: now = { ...first, revision: 3 } };
    const { ids = [], id, kinds } = body as { ids?: string[]; id?: string; kinds?: Roads['askFirst']['on'] };
    now = { ...now, surprises: now.surprises.filter((s) => s.id !== id && !ids.includes(s.id)), held: now.held.filter((h) => h.id !== id), askFirst: { ...now.askFirst, on: kinds ?? now.askFirst.on } };
    return { roads: now };
  };
  answerRequests({
    '/api/workspace/demo/plan': { ...planFile({ checkpoints: [checkpoint('a', { steps: [planStep('a9')] }), checkpoint('b'), checkpoint('Resting')] }), store: 'database', dbId: 'db', revision: 1 },
    '/api/workspace/demo/roads': () => ({ roads: now }),
    '/api/workspace/demo/roads/known': answer,
    '/api/workspace/demo/roads/back': answer,
    '/api/workspace/demo/roads/unknown': answer,
    '/api/workspace/demo/roads/answer': answer,
    '/api/workspace/demo/roads/ask-first': answer,
    '/api/workspace/demo/plan/drafts': { drafts: [], identical: 0 },
    ...(recent ? { '/api/workspace/demo/recent-commits': recent } : {}),
    ...more,
  });
  const board = <BoardSection workspaceId="demo" active panelActions={<button type="button" className="size-7">x</button>} />;
  client = show(width ? <div style={{ width, height: 700 }}>{board}</div> : board, '/workspaces/demo/board');
}

describe('the roads on the Board', () => {
  it('answers one surprise after the other, and the keyboard stays with the answers', async () => {
    showBoard(roads([goal('a'), goal('b')], [dropped('1', 'a', 80), dropped('2', 'b', 40)]));
    await expect.element(headline).toMatchTextContent('2 steps finished, 2 surprises');
    await expect.element(panel).toMatchTextContent('Lost step 1');
    await panel.getByRole('button', { name: 'Fine by me' }).click();
    await expect.element(headline).toMatchTextContent('1 surprise');
    await expect.element(panel).toMatchTextContent('Lost step 2');
    await expect.element(panel.getByRole('button', { name: 'Fine by me' })).toHaveFocus();
    panel.getByRole('button', { name: 'Put it back' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(headline).toMatchTextContent('no surprises');
    await expect.element(headline).toHaveFocus();
    expect(panel.query()).toBeNull();
    expect(sent).toEqual([{ path: 'known', body: { dbId: 'db', ids: ['1'] } }, { path: 'back', body: { dbId: 'db', id: '2' } }]);
  });

  it('takes "Fine by me" back, and the keyboard is on the same surprise again', async () => {
    showBoard(roads([goal('a')], [dropped('1', 'a', 80)]));
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    await expect.element(panel).toMatchTextContent('Lost step 1');
    expect(undo.query()).toBeNull();
    await panel.getByRole('button', { name: 'Fine by me' }).click();
    await expect.element(headline).toMatchTextContent('no surprises');
    undo.element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(headline).toMatchTextContent('1 surprise');
    await expect.element(panel).toMatchTextContent('Lost step 1');
    await expect.element(panel.getByRole('button', { name: 'Fine by me' })).toHaveFocus();
    expect(undo.query()).toBeNull();
    expect(sent.map((one) => one.path)).toEqual(['known', 'unknown']);
  });

  it('opens a finished step from its mark, and the same press closes it', async () => {
    showBoard(roads([goal('a', { finished: [done('a1', 90), done('a2', 20)] })]));
    const mark = page.getByRole('button', { name: 'Finished: Step a1' });
    await mark.click();
    await expect.element(panel).toMatchTextContent('Step a1');
    expect(panel.element().textContent).not.toContain('Step a2');
    await expect.element(mark).toHaveAttribute('aria-pressed', 'true');
    await mark.click();
    expect(panel.query()).toBeNull();
    await mark.click();
    await panel.getByRole('button', { name: 'See all 2' }).click();
    await expect.element(panel).toMatchTextContent('Step a2');
    const all = page.getByRole('button', { name: '2 finished', exact: true });
    await expect.element(all).toHaveAttribute('aria-pressed', 'true');
    await all.click();
    expect(panel.query()).toBeNull();
  });

  it('goes between surprises with the arrows from the road itself, and Escape closes', async () => {
    showBoard(roads([goal('a'), goal('b')], [dropped('1', 'a', 80), dropped('2', 'b', 40)]));
    await expect.element(panel).toMatchTextContent('Lost step 1');
    page.css('[data-surprise="1"]').element().focus();
    await userEvent.keyboard('{ArrowRight}');
    await expect.element(panel).toMatchTextContent('Lost step 2');
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(panel).toMatchTextContent('Lost step 1');
    await userEvent.keyboard('{Escape}');
    expect(panel.query()).toBeNull();
    expect(sent).toEqual([]);
  });

  it('opens a step from the card that names it', async () => {
    showBoard(roads([goal('a'), goal('b')], [dropped('1', 'b', 80, { kind: 'moved', items: [{ id: 'a9', title: 'Wandering step', to: 'a' }], back: 'move' })]));
    await panel.getByRole('button', { name: 'Wandering step' }).click();
    await expect.element(page.css('#board-area')).toBeVisible();
  });

  it('says why an answer was refused and keeps the surprise', async () => {
    showBoard(roads([goal('a')], [dropped('1', 'a', 80)]), new Refusal(409, { error: 'The plan moved on.', code: 'db_changed' }));
    await panel.getByRole('button', { name: 'Put it back' }).click();
    await expect.element(panel.getByRole('alert')).toMatchTextContent('The plan moved on.');
    await expect.element(panel.getByRole('button', { name: 'Put it back' })).toBeEnabled();
  });

  it('answers the small ones together', async () => {
    const small = ['1', '2', '3'].map((id) => dropped(id, 'a', 20 * Number(id), { kind: 'added', size: 'small', back: null }));
    showBoard(roads([goal('a')], small));
    expect(panel.query()).toBeNull();
    await page.getByRole('button', { name: 'See them' }).click();
    await panel.getByRole('button', { name: 'Fine by me, all' }).click();
    await expect.element(headline).toMatchTextContent('no surprises');
    expect(sent).toEqual([{ path: 'known', body: { dbId: 'db', ids: ['1', '2', '3'] } }]);
  });

  it('asks what an agent waits for first, and the answer goes back as one press', async () => {
    showBoard(roads([goal('a', { next: [{ id: 'a9', title: 'Next in a', agents: ['claude'] }] }), goal('b')], [dropped('1', 'a', 80)], { held: [wants('h1', 'a', { also: 2 }), wants('h2', 'b', { asks: [{ kind: 'moved', id: 'm', title: 'Wandering step', after: 'Goal a' }], why: undefined })] }));
    await expect.element(headline).toMatchTextContent('2 questions for you, 2 steps finished, 1 surprise');
    await expect.element(panel).toMatchTextContent('Claude wants to drop a step');
    await expect.element(panel).toMatchTextContent('Reason h1');
    await expect.element(panel).toMatchTextContent('2 other changes belong to it and are made with it.');
    await expect.element(page.getByRole('button', { name: 'Drop “Doubtful step h1”?' })).toHaveAttribute('aria-pressed', 'true');
    panel.getByRole('button', { name: 'Yes, drop it' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(panel).toMatchTextContent('Claude wants to move a step to another goal');
    await expect.element(panel.getByRole('button', { name: 'Yes, move it' })).toHaveFocus();
    await panel.getByRole('button', { name: 'No, leave it' }).click();
    await expect.element(headline).toMatchTextContent('2 steps finished, 1 surprise');
    await expect.element(panel).toMatchTextContent('Lost step 1');
    expect(sent).toEqual([{ path: 'answer', body: { dbId: 'db', id: 'h1', yes: true } }, { path: 'answer', body: { dbId: 'db', id: 'h2', yes: false } }]);
  });

  it('lets every question be read before one is answered, also two about the same goal', async () => {
    showBoard(roads([goal('a', { next: [{ id: 'a9', title: 'Next in a' }] })], [], { held: [wants('h1', 'a'), wants('h2', 'a')] }));
    await expect.element(panel).toMatchTextContent('Reason h1');
    const next = panel.getByRole('button', { name: 'Next question' });
    await next.click();
    await expect.element(panel).toMatchTextContent('Reason h2');
    await expect.element(next).toHaveFocus();
    expect(page.css('[data-surprise="held:h2"][aria-pressed="true"]').query()).not.toBeNull();
    await next.click();
    await expect.element(panel).toMatchTextContent('Reason h1');
    expect(sent).toEqual([]);
  });

  it('gives what belongs to no goal a road to come back to', async () => {
    const outside = goal('', { title: 'Outside the goals', outside: true, finished: [], finishedBefore: 0, next: [] });
    showBoard(roads([outside], [dropped('1', '', 80, { back: null })], { held: [wants('h1', '', { goal: null })] }));
    await expect.element(panel).toMatchTextContent('Reason h1');
    await panel.getByRole('button', { name: 'Close' }).click();
    expect(panel.query()).toBeNull();
    await page.getByRole('button', { name: /^1 step dropped/ }).click();
    await expect.element(panel).toMatchTextContent('Lost step 1');
    expect(page.getByRole('button', { name: 'Outside the goals' }).query()).toBeNull();
    await page.css('[data-surprise="held:h1"]').click();
    await expect.element(panel).toMatchTextContent('Reason h1');
  });

  it('says it when the plan had changed before the yes', async () => {
    showBoard(roads([goal('a')], [], { held: [wants('h1', 'a')] }), new Refusal(409, { error: 'The plan has changed since this was asked.', code: 'db_changed' }));
    await panel.getByRole('button', { name: 'Yes, drop it' }).click();
    await expect.element(page.getByRole('alert')).toMatchTextContent('The plan has changed since this was asked.');
  });

  it('switches on what agents ask about, from the surprise itself and all together', async () => {
    showBoard(roads([goal('a')], [dropped('1', 'a', 80)]));
    const drops = page.getByRole('switch', { name: 'Ask me before steps are dropped' });
    await expect.element(panel).toMatchTextContent('Last week you would have been asked once');
    await drops.click();
    await expect.element(drops).toBeChecked();
    await page.getByRole('button', { name: 'Agents ask you first about 1 kind of change' }).click();
    await expect.element(panel).toMatchTextContent('11 times, which is a lot to read');
    await page.getByRole('switch', { name: 'Ask me before steps move to another goal' }).click();
    await drops.click();
    await expect.element(page.getByRole('button', { name: 'Agents ask you first about 1 kind of change' })).toBeVisible();
    expect(sent.map((one) => (one.body as { kinds: string[] }).kinds)).toEqual([['dropped'], ['dropped', 'moved'], ['moved']]);
    await userEvent.keyboard('{Escape}');
    await expect.element(page.getByRole('button', { name: /^Agents ask you first/ })).toHaveFocus();
  });

  it('tells what an agent chose with the finished step, asks nothing about it, and says it is merged once that is known', async () => {
    const view = roads([goal('a', { finished: [done('a1', 90), done('a2', 60, { chose: 'Semicolons' })] })]);
    let recent: object = { at: ago(0), from: ago(168), commits: [] };
    showBoard(view, undefined, () => recent);
    await expect.element(headline).toMatchTextContent('2 steps finished, no surprises');
    expect(page.getByRole('button', { name: 'Fine by me' }).query()).toBeNull();
    await page.getByRole('button', { name: 'Finished: Step a2' }).click();
    const steps = page.getByRole('region', { name: 'Finished steps' });
    await expect.element(steps).toMatchTextContent('Chosen for you: Semicolons');
    await expect.element(steps).not.toMatchTextContent('Merged');
    recent = { ...recent, commits: [{ repo: 'app', commits: [], more: 0 }], merged: ['a2'] };
    await client.invalidateQueries({ queryKey: ['recent-commits', 'demo'] });
    await expect.element(steps).toMatchTextContent('Merged');
    await expect.element(page.getByRole('list', { name: 'What the marks mean' })).toMatchTextContent('Merged');
  });

  it('opens a goal and comes back to it, also one that nothing happened to', async () => {
    showBoard(roads([goal('a')]));
    for (const name of ['Goal a', 'Resting']) {
      if (name === 'Resting') await page.getByRole('button', { name: /not started or resting/ }).click();
      await page.getByTestId('roads').getByRole('button', { name, exact: true }).click();
      await expect.element(page.css('#board-area')).toBeVisible();
      await userEvent.keyboard('{Escape}');
      await expect.element(page.getByTestId('roads').getByRole('button', { name, exact: true })).toHaveFocus();
    }
  });

  it('leaves Review and Note to the menu and the goals', async () => {
    showBoard(roads([goal('a')]));
    await expect.element(headline).toBeVisible();
    const corner = [page.getByRole('button', { name: 'Review' }), page.getByRole('button', { name: 'Add a note' })];
    for (const button of corner) expect(button.query()).toBeNull();
    await page.getByTestId('roads').getByRole('button', { name: 'Goal a', exact: true }).click();
    for (const button of corner) await expect.element(button.first()).toBeVisible();
  });

  const assigned = { '/api/workspace/demo/work': {
    guidance: { version: 1, revision: 1, workType: 'feature', size: 'standard', assignment: { stage: 'implement', objective: 'Export the reports', expectedOutput: '', stopCondition: '' }, documents: [] },
    lifecycle: null, assignment: '', sharedDocuments: [],
  } };

  it('has no bars above the roads, and what they held is an icon away', async () => {
    showBoard(roads([goal('a')]), undefined, undefined, assigned);
    await expect.element(headline).toBeVisible();
    const top = page.css('[data-board-pane]').element().getBoundingClientRect().top;
    expect(headline.element().getBoundingClientRect().top - top).toBeLessThan(20);
    expect(page.getByTestId('board-now-line').query()).toBeNull();
    expect(page.getByTestId('assignment-card').query()).toBeNull();
    expect(page.getByRole('button', { name: 'Board index' }).query()).toBeNull();
    await expect.element(page.getByRole('button', { name: 'Board history' })).toBeVisible();

    const assignment = page.getByRole('button', { name: 'Assignment', exact: true });
    await assignment.click();
    await expect.element(page.getByTestId('assignment-panel')).toMatchTextContent('Export the reports');
    await userEvent.keyboard('{Escape}');
    expect(page.getByTestId('assignment-panel').query()).toBeNull();
    await expect.element(assignment).toHaveFocus();
  });

  it('opens its index from the search, gives the keyboard back to it, and has the search in a goal too', async () => {
    showBoard(roads([goal('a')]));
    const search = page.getByRole('button', { name: 'Search the board' });
    await search.click();
    await expect.element(page.getByRole('navigation', { name: 'Board index' }).getByRole('searchbox')).toHaveFocus();
    await page.getByRole('button', { name: 'Board index' }).click();
    await expect.element(search).toHaveFocus();
    await page.getByTestId('roads').getByRole('button', { name: 'Goal a', exact: true }).click();
    await search.click();
    await expect.element(page.getByRole('navigation', { name: 'Board index' }).getByRole('searchbox')).toHaveFocus();
  });

  it('goes from Now to the step an agent is on', async () => {
    const many = Array.from({ length: 12 }, (_, i) => goal(`g${i}`));
    showBoard(roads([...many, goal('a', { next: [{ id: 'a9', title: 'Write the export', agents: ['claude'] }] })]));
    const step = page.getByRole('button', { name: 'Write the export', exact: true });
    await expect.element(step).not.toBeInViewport();
    await page.getByRole('button', { name: 'Now: Write the export' }).click();
    await expect.element(step).toHaveFocus();
    await expect.element(step).toBeInViewport();
  });

  // All the icons there can be at once: a question of the plan, the assignment, news, search and history
  const everything = {
    ...assigned,
    '/api/workspace/demo/news': () => whatsNew({ plan: { items: [{ kind: 'step-done', text: 'Step a1', at: ago(1) }], more: 0 } as never }),
    '/api/workspace/demo/plan': { ...planFile({ checkpoints: [checkpoint('a', { steps: [planStep('a9')], decisions: [decision('Which one?')] })] }), store: 'database', dbId: 'db', revision: 1 },
  };
  for (const width of [380, 540, 600, 660, 1000]) {
    it(`keeps its words clear of the icons at ${width}`, async () => {
      const finished = Array.from({ length: 28 }, (_, i) => done(`s${i}`, 160 - i));
      const surprises = Array.from({ length: 12 }, (_, i) => dropped(String(i), 'a', 100 - i));
      showBoard(roads([goal('a', { finished })], surprises, { held: [wants('h1', 'a')] }), undefined, undefined, everything, width);
      await expect.element(headline).toMatchTextContent('1 question for you, 28 steps finished, 12 surprises');
      await expect.element(page.getByRole('button', { name: 'Assignment', exact: true })).toBeVisible();
      const icons = [...page.getByTestId('roads-tools').element().querySelectorAll('button')].map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect()] as const);
      expect(icons.map(([name]) => name)).toEqual(['1 question waits', 'Assignment', "What's new: 1 change since you looked", 'Search the board', 'Board history', 'x']);
      const words = [...page.getByTestId('roads').element().querySelectorAll('header h2, header p')].flatMap((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return [...range.getClientRects()];
      });
      const handle = page.getByRole('slider', { name: 'Go back in time' }).element().getBoundingClientRect();
      const hit = (a: DOMRect, b: DOMRect) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
      for (const [name, icon] of icons) {
        expect(words.some((line) => hit(line, icon)), `${name} over the words`).toBe(false);
        expect(hit(handle, icon), `${name} over the time line`).toBe(false);
      }
    });
  }

  it('offers the history only where it stays, so a list opened while the roads are read does not close', async () => {
    let answer!: (roads: null) => void;
    const waiting = new Promise<null>((resolve) => { answer = resolve; });
    const read = vi.fn(async () => ({ roads: await waiting }));
    showBoard(roads([goal('a')]), undefined, undefined, { '/api/workspace/demo/roads': read });
    await expect.element(page.getByRole('button', { name: 'x', exact: true })).toBeVisible();
    await expect.poll(() => read.mock.calls.length).toBeGreaterThan(0);
    await expect.element(page.getByTestId('roads-tools')).toBeInTheDocument();
    expect(page.getByRole('button', { name: 'Board history' }).query()).toBeNull();
    answer(null);
    await expect.element(page.getByTestId('board-now-line').getByRole('button', { name: 'Board history' })).toBeVisible();
  });

  it('keeps the cards, and a list opened over them, while roads that could not be read are read again', async () => {
    let held = false;
    const read = vi.fn(() => held ? new Promise<never>(() => {}) : new Refusal(500, { error: 'Not now.' }));
    showBoard(roads([goal('a')]), undefined, undefined, { '/api/workspace/demo/roads': read, '/api/workspace/demo/board/history': { finished: [], entries: [] } });
    const line = page.getByTestId('board-now-line');
    await expect.element(line, { timeout: 5000 }).toBeVisible();
    await line.getByRole('button', { name: 'Board history' }).click();
    const history = page.getByRole('dialog', { name: 'Board history' });
    await expect.element(history).toBeVisible();
    held = true;
    void client.invalidateQueries({ queryKey: roadsKey('demo') });
    await expect.poll(() => client.getQueryState(roadsKey('demo'))?.status).toBe('pending');
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    await expect.element(line).toBeVisible();
    await expect.element(history).toBeVisible();
  });

  it('shows the cards for a plan without a history', async () => {
    answerRequests({ '/api/workspace/demo/plan': planFile({ checkpoints: [checkpoint('a')] }) });
    show(<BoardSection workspaceId="demo" active />, '/workspaces/demo/board');
    await expect.element(page.css('#board-overview button.board-area').first()).toBeVisible();
    expect(page.getByTestId('roads').query()).toBeNull();
  });
});

const none = () => {};
const noSteps: ReadonlySet<string> = new Set();
function draw(view: Roads, width: number) {
  answerRequests({});
  show(<div style={{ width, height: 760 }}><RoadsView workspaceId="demo" roads={view} merged={noSteps} goals={[]} readOnly onOpenGoal={none} onOpenStep={none} /></div>);
}
const crowd = roads(
  Array.from({ length: 6 }, (_, g) => goal(`g${g}`, {
    title: 'A goal with a long name that says everything about what it is for',
    finished: Array.from({ length: 40 }, (_, i) => done(`g${g}s${i}`, 165 - i * 4, { origin: i % 3 ? 'plan' : 'asked' })), loose: 9,
    next: [{ id: `g${g}n`, title: 'Show how much of the limit each agent has left and when it resets', agents: ['claude', 'codex'] }, { id: `g${g}d`, title: 'Which one should it be, in the end?', yours: true }],
  })),
  Array.from({ length: 120 }, (_, i) => dropped(String(i), `g${i % 6}`, 1 + ((i * 37) % 166), i % 4 ? { kind: 'added', size: 'small' } : { kind: i % 8 ? 'rewritten' : 'dropped', after: 'Only the last two conversations stay open, the rest close by themselves' })),
);

describe('a question on the road', () => {
  const lane = page.getByTestId('road-lane');
  const about = (id: string) => ({ held: [wants('h1', 'a', { asks: [{ kind: 'dropped' as const, id, title: 'Doubtful step' }] })] });
  const next = [{ id: 'a8', title: 'Write it' }, { id: 'a9', title: 'Send it' }];

  it('stands for the step it is about, and behind the step an agent is on', async () => {
    draw(roads([goal('a', { next, loose: 3 })], [], about('a8')), 1100);
    await expect.element(lane).toMatchTextContent('Drop “Doubtful step”?');
    await expect.element(lane).not.toMatchTextContent('Write it');
    await expect.element(lane).toMatchTextContent('Send it');
    await expect.element(lane).toMatchTextContent('3 more');
  });

  it('keeps the step in sight while an agent works on it', async () => {
    draw(roads([goal('a', { next: [{ ...next[0]!, agents: ['codex'] }, next[1]!], loose: 3 })], [], about('a8')), 1100);
    await expect.element(lane).toMatchTextContent('Write it');
    await expect.element(lane).toMatchTextContent('4 more');
  });

  it('keeps every answer within reach on a narrow Board', async () => {
    answerRequests({});
    const view = roads([goal('a')], [], { held: [wants('h1', 'a', { asks: [1, 2].map((n) => ({ kind: 'rewritten' as const, id: `r${n}`, title: `Old words ${n}`, after: 'New words' })) }), wants('h2', 'a')] });
    show(<div style={{ width: 360, height: 760 }}><RoadsView workspaceId="demo" roads={view} merged={noSteps} goals={[]} readOnly={false} onOpenGoal={none} onOpenStep={none} /></div>);
    await expect.element(panel).toBeVisible();
    const edge = page.getByTestId('roads').element().getBoundingClientRect().right;
    for (const name of ['Yes, change them', 'No, leave them', 'Close']) expect(panel.getByRole('button', { name }).element().getBoundingClientRect().right, name).toBeLessThanOrEqual(edge);
  });
});

describe('a crowd on the roads', () => {
  for (const width of [340, 560, 900, 1200]) {
    it(`has no words over each other and nothing cut off at ${width}`, async () => {
      draw(crowd, width);
      await expect.element(headline).toMatchTextContent('240 steps finished, 30 surprises');
      const view = page.getByTestId('roads').element();
      const scroller = view.querySelector('ul')!.parentElement!;
      expect(scroller.scrollWidth).toBeLessThanOrEqual(scroller.clientWidth);
      for (const lane of view.querySelectorAll('[data-testid=road-lane]')) {
        const labels = [...lane.querySelectorAll<HTMLElement>('button[data-surprise] > span')].map((el) => el.getBoundingClientRect());
        for (const [i, a] of labels.entries()) for (const b of labels.slice(i + 1)) expect(a.right <= b.left + 1 || b.right <= a.left + 1, `${a.left}-${a.right} over ${b.left}-${b.right}`).toBe(true);
        for (const button of lane.querySelectorAll('button')) {
          const box = button.getBoundingClientRect();
          expect(Math.min(box.height, Math.max(box.width, 24)), button.textContent ?? '').toBeGreaterThanOrEqual(23.5);
        }
      }
    });
  }
});

describe('a refresh', () => {
  /** Every road that was written to after `change`. */
  async function touched(first: Roads, second: Roads) {
    let now = first;
    answerRequests({
      '/api/workspace/demo/plan': { ...planFile({ checkpoints: [checkpoint('a'), checkpoint('b')] }), store: 'database', dbId: 'db', revision: 1 },
      '/api/workspace/demo/roads': () => ({ roads: now }),
      '/api/workspace/demo/plan/drafts': { drafts: [], identical: 0 },
    });
    const client = show(<BoardSection workspaceId="demo" active />, '/workspaces/demo/board');
    await expect.element(page.getByRole('button', { name: 'Goal b', exact: true })).toBeVisible();
    const lanes = [...document.querySelectorAll('[data-testid=road-lane]')];
    const written = new Set<string>();
    const observer = new MutationObserver((list) => { for (const { target } of list) for (const lane of lanes) if (lane.contains(target)) written.add(lane.getAttribute('data-id')!); });
    for (const lane of lanes) observer.observe(lane, { subtree: true, childList: true, attributes: true, characterData: true });
    now = second;
    // As the live feed does when the plan changed
    await client.invalidateQueries({ queryKey: roadsKey('demo') });
    expect(client.getQueryData(roadsKey('demo'))).toEqual(second);
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
    observer.disconnect();
    return [...written];
  }

  it('that brought nothing draws nothing, and news of one goal draws that one', async () => {
    const first = roads([goal('a'), goal('b')], [], { to: new Date(NOW - 120_000).toISOString() });
    expect(await touched(first, { ...first, to: new Date(NOW - 60_000).toISOString() })).toEqual([]);
  });

  it('with one more step to come in one goal draws that goal alone', async () => {
    const first = roads([goal('a'), goal('b')]);
    expect(await touched(first, { ...first, revision: 2, goals: [goal('a'), goal('b', { loose: 4, next: [{ id: 'b8', title: 'Another one first' }] })] })).toEqual(['checkpoint:b']);
  });
});

describe('playing the roads', () => {
  const told = roads(
    [goal('a', { finished: [done('a1', 150), done('a2', 30)] }), goal('b', { finished: [done('b1', 100)] })],
    [dropped('late', 'b', 60)],
    { known: [dropped('early', 'a', 120)] },
  );
  const slider = page.getByRole('slider', { name: 'Go back in time' });
  const lane = (id: string) => page.css(`[data-id="checkpoint:${id}"]`);
  const next = (id: string) => page.getByText(`Next in ${id}`);
  afterEach(() => { vi.useRealTimers(); });

  it('goes back moment by moment with the keyboard, and says only what was so by then', async () => {
    draw(told, 1100);
    await expect.element(headline).toMatchTextContent('3 steps finished, 1 surprise');
    await expect.element(next('a')).toBeVisible();
    slider.element().focus();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(headline).toMatchTextContent('3 steps finished, 2 surprises');
    await expect.element(page.getByText('Finished: Step a2')).toBeVisible();
    await userEvent.keyboard('{ArrowLeft}');
    await expect.element(headline).toMatchTextContent('2 steps finished, 2 surprises');
    await expect.element(page.getByText('Claude dropped a step from your plan: Lost step late')).toBeVisible();
    await expect.element(lane('a')).toMatchTextContent('1 finished');
    await expect.element(next('a')).not.toBeVisible();
    await expect.element(panel).toMatchTextContent('Lost step late');
    // A page is a surprise further, here the one the person has answered: it is told and not asked about again.
    await userEvent.keyboard('{PageUp}');
    await expect.element(panel).toMatchTextContent('Lost step early');
    await expect.element(panel).toMatchTextContent('You answered this');
    expect(panel.getByRole('button', { name: 'Put it back' }).query()).toBeNull();
    expect(lane('b').element().textContent).not.toContain('surprise');
    await userEvent.keyboard('{Home}');
    await expect.element(headline).toMatchTextContent('The plan as you knew it');
    expect(panel.query()).toBeNull();
    await userEvent.keyboard('{End}');
    await expect.element(headline).toMatchTextContent('3 steps finished, 1 surprise');
    await expect.element(slider).toHaveAttribute('aria-valuetext', 'Now');
    await expect.element(next('a')).toBeVisible();
    await expect.element(panel).toMatchTextContent('Lost step late');
  });

  it('plays from the plan they knew to now, waits at each surprise, and draws a road only when something happened on it', async () => {
    draw(told, 1100);
    await expect.element(headline).toMatchTextContent('3 steps finished');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'performance'] });
    const frames = async (ms: number) => { for (let at = 0; at < ms; at += 16) await vi.advanceTimersByTimeAsync(16); };
    (page.getByRole('button', { name: 'Replay' }).element() as HTMLElement).click();
    await frames(320);
    expect(headline.element().textContent).toBe('The plan as you knew it');
    const drawn: string[] = [];
    const observer = new MutationObserver((list) => {
      // The parts that follow the line move on every frame; that is not drawing.
      const written = list.filter(({ target, attributeName }) => !(attributeName === 'style' && (target as Element).classList.contains('road-moves')));
      if (!written.length) return;
      const ids = new Set(written.flatMap(({ target }) => (target instanceof Element ? target : target.parentElement)?.closest('[data-testid=road-lane]')?.getAttribute('data-id') ?? []));
      drawn.push([...ids].sort().join('+'));
    });
    for (const one of document.querySelectorAll('[data-testid=road-lane]')) observer.observe(one, { subtree: true, childList: true, attributes: true, characterData: true });
    const place = () => document.querySelector<HTMLElement>('[data-replay] .road-past')!.style.getPropertyValue('--play');
    let stoppedAt = 0;
    const seen = new Set<string>();
    for (let i = 0; i < 700 && document.querySelector('[data-replay]'); i += 1) {
      const before = place();
      await frames(16);
      if (document.querySelector('[data-replay]') && place() === before) stoppedAt += 1;
      const said = panel.query()?.textContent;
      if (said) seen.add(said.includes('Lost step early') ? 'early' : 'late');
    }
    observer.disconnect();
    expect([...seen]).toEqual(['early', 'late']);
    expect(stoppedAt * 16).toBeGreaterThan(3000);
    expect(headline.element().textContent).toBe('3 steps finished, 1 surprise');
    expect(page.getByRole('button', { name: 'Replay' }).query()).not.toBeNull();
    // Five moments, and the way back to now, over some hundreds of frames
    expect(drawn.length).toBeLessThanOrEqual(7);
    expect(drawn.slice(0, 1)).toEqual(['checkpoint:a']);
  });

  it('stops where the person takes the handle, and goes on from there', async () => {
    draw(told, 900);
    await page.getByRole('button', { name: 'Replay' }).click();
    await expect.element(page.getByRole('button', { name: 'Pause' })).toBeVisible();
    await slider.fill('400');
    await expect.element(page.getByRole('button', { name: 'Replay' })).toBeVisible();
    for (const past of document.querySelectorAll<HTMLElement>('[data-replay] .road-past')) expect(past.style.getPropertyValue('--play')).toBe('400.0');
    await page.getByRole('button', { name: 'Now', exact: true }).click();
    await expect.element(headline).toMatchTextContent('3 steps finished');
    expect(document.querySelector('[data-replay]')).toBeNull();
  });
});
