import { beforeEach, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { RoadGoal, RoadStep, RoadSurprise, RoadsView as Roads } from '../../../../../src/shared/roads.js';
import { checkpoint, planFile, step as planStep } from '../../../../e2e/planData.ts';
import { answerRequests, Refusal, show, type ScreenRequest } from '../../../test-support/screen.js';
import { BoardSection } from '../BoardSection.js';
import { RoadsView } from './RoadsView.js';

const NOW = new Date(2026, 11, 24, 12).getTime();
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const done = (id: string, hours: number, over: Partial<RoadStep> = {}): RoadStep => ({ id, title: `Step ${id}`, at: ago(hours), by: 'claude', origin: 'plan', ...over });
const goal = (id: string, over: Partial<RoadGoal> = {}): RoadGoal => ({ id, title: `Goal ${id}`, done: false, finished: [done(`${id}1`, 90)], finishedBefore: 1, next: [{ id: `${id}9`, title: `Next in ${id}` }], loose: 0, ...over });
const dropped = (id: string, goalId: string, hours: number, over: Partial<RoadSurprise> = {}): RoadSurprise => ({ id, kind: 'dropped', size: 'big', goal: goalId, at: ago(hours), by: 'claude', items: [{ id: `${id}s`, title: `Lost step ${id}` }], back: 'restore', ...over });
const roads = (goals: RoadGoal[], surprises: RoadSurprise[] = [], over: Partial<Roads> = {}): Roads => ({ dbId: 'db', revision: 1, from: ago(168), to: new Date(NOW).toISOString(), goals, surprises, known: [], quiet: { open: 0, done: 0 }, ...over });

const headline = page.getByRole('heading', { level: 2 });
const panel = page.getByTestId('surprise-panel');
let sent: Array<Pick<ScreenRequest, 'path' | 'body'>>;
beforeEach(() => { sent = []; });

/** A Board on a plan with these roads. Answering a surprise takes it off, as the server would. */
function showBoard(first: Roads, refuse?: Refusal) {
  let now = first;
  const answer = ({ path, body }: ScreenRequest) => {
    sent.push({ path: path.split('/').pop()!, body });
    if (refuse) return refuse;
    const { ids = [], id } = body as { ids?: string[]; id?: string };
    now = { ...now, surprises: now.surprises.filter((s) => s.id !== id && !ids.includes(s.id)) };
    return { roads: now };
  };
  answerRequests({
    '/api/workspace/demo/plan': { ...planFile({ checkpoints: [checkpoint('a', { steps: [planStep('a9')] }), checkpoint('b'), checkpoint('Resting')] }), store: 'database', dbId: 'db', revision: 1 },
    '/api/workspace/demo/roads': () => ({ roads: now }),
    '/api/workspace/demo/roads/known': answer,
    '/api/workspace/demo/roads/back': answer,
    '/api/workspace/demo/plan/drafts': { drafts: [], identical: 0 },
  });
  show(<BoardSection workspaceId="demo" active />, '/workspaces/demo/board');
}

describe('the roads on the Board', () => {
  it('answers one surprise after the other, and the keyboard stays with the answers', async () => {
    showBoard(roads([goal('a'), goal('b')], [dropped('1', 'a', 80), dropped('2', 'b', 40)]));
    await expect.element(headline).toHaveTextContent('2 steps finished, 2 surprises');
    await expect.element(panel).toHaveTextContent('Lost step 1');
    await panel.getByRole('button', { name: 'Fine by me' }).click();
    await expect.element(headline).toHaveTextContent('1 surprise');
    await expect.element(panel).toHaveTextContent('Lost step 2');
    await expect.element(panel.getByRole('button', { name: 'Fine by me' })).toHaveFocus();
    panel.getByRole('button', { name: 'Put it back' }).element().focus();
    await userEvent.keyboard('{Enter}');
    await expect.element(headline).toHaveTextContent('no surprises');
    await expect.element(headline).toHaveFocus();
    expect(panel.query()).toBeNull();
    expect(sent).toEqual([{ path: 'known', body: { dbId: 'db', ids: ['1'] } }, { path: 'back', body: { dbId: 'db', id: '2' } }]);
  });

  it('says why an answer was refused and keeps the surprise', async () => {
    showBoard(roads([goal('a')], [dropped('1', 'a', 80)]), new Refusal(409, { error: 'The plan moved on.', code: 'db_changed' }));
    await panel.getByRole('button', { name: 'Put it back' }).click();
    await expect.element(panel.getByRole('alert')).toHaveTextContent('The plan moved on.');
    await expect.element(panel.getByRole('button', { name: 'Put it back' })).toBeEnabled();
  });

  it('answers the small ones together', async () => {
    const small = ['1', '2', '3'].map((id) => dropped(id, 'a', 20 * Number(id), { kind: 'added', size: 'small', back: null }));
    showBoard(roads([goal('a')], small));
    expect(panel.query()).toBeNull();
    await page.getByRole('button', { name: 'See them' }).click();
    await panel.getByRole('button', { name: 'Fine by me, all' }).click();
    await expect.element(headline).toHaveTextContent('no surprises');
    expect(sent).toEqual([{ path: 'known', body: { dbId: 'db', ids: ['1', '2', '3'] } }]);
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
  Array.from({ length: 120 }, (_, i) => dropped(String(i), `g${i % 6}`, 1 + ((i * 37) % 166), i % 4 ? { kind: 'added', size: 'small' } : { kind: i % 8 ? 'chose' : 'dropped', after: 'Only the last two conversations stay open, the rest close by themselves' })),
);

describe('a crowd on the roads', () => {
  for (const width of [340, 560, 900, 1200]) {
    it(`has no words over each other and nothing cut off at ${width}`, async () => {
      draw(crowd, width);
      await expect.element(headline).toHaveTextContent('240 steps finished, 30 surprises');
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
    let reads = 0;
    answerRequests({
      '/api/workspace/demo/plan': { ...planFile({ checkpoints: [checkpoint('a'), checkpoint('b')] }), store: 'database', dbId: 'db', revision: 1 },
      '/api/workspace/demo/roads': () => { reads += 1; return { roads: now }; },
      '/api/workspace/demo/plan/drafts': { drafts: [], identical: 0 },
    });
    show(<BoardSection workspaceId="demo" active />, '/workspaces/demo/board');
    await expect.element(page.getByRole('button', { name: 'Goal b', exact: true })).toBeVisible();
    const lanes = [...document.querySelectorAll('[data-testid=road-lane]')];
    const written = new Set<string>();
    const observer = new MutationObserver((list) => { for (const { target } of list) for (const lane of lanes) if (lane.contains(target)) written.add(lane.getAttribute('data-id')!); });
    for (const lane of lanes) observer.observe(lane, { subtree: true, childList: true, attributes: true, characterData: true });
    now = second;
    const before = reads;
    // The app reads again when its window gets the focus and what it has is old
    const later = Date.now() + 60_000;
    const { now: realNow } = Date;
    Date.now = () => later;
    window.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('visibilitychange'));
    await expect.poll(() => reads).toBeGreaterThan(before);
    await expect.poll(() => (second.revision === first.revision ? true : headline.element().textContent)).toBeTruthy();
    await new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)); });
    observer.disconnect();
    Date.now = realNow;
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
