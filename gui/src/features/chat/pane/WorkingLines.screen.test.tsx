import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import '../../../index.css';
import type { ConversationSnapshot, ConversationSubagent, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { turnWork } from '../chatWork.js';
import { roomView } from './roomView.js';
import { useTurnClock } from './useTurnClock.js';
import type { TurnSteps } from './useTurnSteps.js';
import { WorkingLines } from './WorkingLines.js';

const noSteps: TurnSteps = { finished: [], liveOf: () => undefined, openKey: undefined, toggle: () => {} };
type Said = { by: string; kind: 'agent' | 'permission' };
let root: Root;

function Lines({ snapshot, steps = noSteps }: { snapshot: ConversationSnapshot; steps?: TurnSteps }) {
  const room = roomView(snapshot, null);
  return <WorkingLines snapshot={snapshot} room={room} steps={steps} clock={useTurnClock(snapshot, room)} statusId="status" />;
}

/** A chat in which each of these agents works, after these entries. */
function chat(agents: string[], said: Said[]): ConversationSnapshot {
  const participants = agents.map((id) => ({ id, alias: id, agent: id, agentName: id, status: 'working', turnId: `turn-${id}` }) as RoomParticipantSnapshot);
  return {
    id: 'chat', agent: agents[0], agentName: agents[0], status: 'working', turnId: `turn-${agents[0]}`,
    entries: [{ kind: 'user', text: 'Go' }, ...said.map(({ by, kind }, index) => kind === 'agent' ? { kind, text: `${by} ${index}` } : { kind, requestId: `${index}`, status: 'waiting' })],
    room: { participants, leftParticipants: [], focusedParticipantId: agents[0], entryMeta: [{}, ...said.map(({ by }) => ({ participantId: by }))], pendingHops: [], activeExchange: null, agentTalkMode: 'auto', turnMode: 'parallel' },
  } as unknown as ConversationSnapshot;
}
const show = (agents: string[], said: Said[] = []) => flushSync(() => root.render(<Lines snapshot={chat(agents, said)} />));
const pass = (seconds: number) => flushSync(() => { vi.advanceTimersByTime(seconds * 1000); });
const line = (agent: string) => page.getByRole('status').filter({ hasText: agent });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  document.body.innerHTML = '<div id="lines"></div>';
  root = createRoot(document.querySelector('#lines')!);
});
afterEach(() => { root.unmount(); vi.useRealTimers(); });

it('keeps the previous reply still at the bottom of a narrow chat as steps change', () => {
  const box = document.querySelector<HTMLElement>('#lines')!;
  box.className = 'h-40 w-80 overflow-y-auto px-4 py-4';
  const snapshot = chat(['Codex'], []);
  const update = (title?: string) => {
    const [turn] = turnWork(title ? [{ kind: 'activity', id: 'step', title, status: 'in_progress', paths: [] }] : []);
    flushSync(() => root.render(<>
      <div style={{ height: 200 }} />
      <article>Previous reply</article>
      <Lines snapshot={snapshot} steps={{ ...noSteps, liveOf: () => turn }} />
    </>));
    box.scrollTop = box.scrollHeight;
    return box.querySelector('article')!.getBoundingClientRect().top;
  };
  const top = update('Read file');
  const command = 'Run npm test -- --project gui --run src/features/chat/pane/WorkingLines.screen.test.tsx';
  expect(update(command)).toBe(top);
  expect(box.querySelector('[data-agent-working-step]')?.getAttribute('title')).toBe(command);
  expect(box.scrollWidth).toBe(box.clientWidth);
  expect(update()).toBe(top);
});

it('gives each agent at work its own time, from when its turn was first seen', async () => {
  show(['Claude']);
  pass(30);
  await expect.element(line('Claude')).toMatchTextContent('30s');
  show(['Claude', 'Codex']);
  pass(10);
  await expect.element(line('Claude')).toMatchTextContent('40s');
  await expect.element(line('Codex')).toMatchTextContent('10s');
});

it('offers a way out only for the agent that shows nothing for a minute', async () => {
  show(['Claude', 'Codex']);
  show(['Claude', 'Codex'], [{ by: 'Codex', kind: 'agent' }]);
  pass(61);
  await expect.element(line('Nothing from Claude yet')).toBeVisible();
  expect(document.body.textContent).not.toContain('Nothing from Codex yet');
  show(['Claude', 'Codex'], [{ by: 'Codex', kind: 'agent' }, { by: 'Claude', kind: 'agent' }]);
  expect(document.body.textContent).not.toContain('Nothing from');
});

it('says which agent waits for the person, and goes on for the other', async () => {
  show(['Claude', 'Codex'], [{ by: 'Codex', kind: 'permission' }]);
  await expect.element(line('Codex')).toMatchTextContent('Codex is waiting for your answer above.');
  await expect.element(line('Claude')).toMatchTextContent('Claude is working');
  show(['Claude'], [{ by: 'Claude', kind: 'permission' }]);
  await expect.element(page.getByRole('status')).toMatchTextContent('Claude is waiting for your answer above.');
});

it('says that an agent waits for its helpers, and not that it shows nothing', async () => {
  const helper = (sessionId: string, status: ConversationSubagent['status'], startedAt: number) =>
    ({ sessionId, status, startedAt, participantId: 'Claude', anchorEntryIndex: 0, title: sessionId, trace: [] }) as unknown as ConversationSubagent;
  const wait = (...helpers: ConversationSubagent[]) => {
    const snapshot = { ...chat(['Claude'], []), subagents: helpers };
    const [turn] = turnWork(snapshot.entries, snapshot.room?.entryMeta, helpers);
    flushSync(() => root.render(<Lines snapshot={snapshot} steps={{ ...noSteps, liveOf: () => turn }} />));
  };
  const now = Date.now();
  wait(helper('one', 'running', now - 5_000), helper('two', 'running', now), helper('three', 'done', now - 9_000));
  pass(67);
  await expect.element(line('Claude')).toMatchTextContent('Waiting for 2 helpers');
  await expect.element(line('Claude')).toMatchTextContent('1m 12s');
  await expect.element(page.getByText('Claude is working. Waiting for 2 helpers', { exact: true })).toBeInTheDocument();
  await expect.element(page.getByRole('button', { name: '3 helpers', exact: true })).toBeVisible();
  expect(document.body.textContent).not.toContain('Nothing from');
  wait(helper('one', 'done', now), helper('two', 'done', now));
  await expect.element(line('Claude')).toMatchTextContent('Claude is working');
});

it('says that an agent waits for CI, with how far the checks are, and not that it runs a command', async () => {
  const snapshot = chat(['Claude'], []);
  const step = { kind: 'activity', id: 'ci', title: 'gh pr checks 733 --watch', tool: 'execute', status: 'in_progress', paths: [], startedAt: Date.now() } as const;
  const [turn] = turnWork([...snapshot.entries, { ...step, paths: [] }], [...snapshot.room!.entryMeta, { participantId: 'Claude' } as never], []);
  const room = roomView(snapshot, null);
  const Waits = () => <WorkingLines snapshot={snapshot} room={room} steps={{ ...noSteps, liveOf: () => turn }} clock={useTurnClock(snapshot, room)} statusId="status"
    renderChecks={({ prs }) => <button type="button">12 of 16 passed on {prs[0]}</button>} />;
  flushSync(() => root.render(<Waits />));
  pass(240);
  await expect.element(line('Claude')).toMatchTextContent('Waiting for CI on #733');
  await expect.element(line('Claude')).toMatchTextContent('4m 00s');
  await expect.element(page.getByRole('button', { name: '12 of 16 passed on 733' })).toBeVisible();
  expect(document.body.textContent).not.toContain('gh pr checks');
});
