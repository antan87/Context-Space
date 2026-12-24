import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { page } from 'vitest/browser';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import type { ConversationSnapshot, RoomParticipantSnapshot } from '../../../../../src/agent/conversation-types.js';
import { roomView } from './roomView.js';
import { useTurnClock } from './useTurnClock.js';
import type { TurnSteps } from './useTurnSteps.js';
import { WorkingLines } from './WorkingLines.js';

const noSteps: TurnSteps = { finished: [], liveOf: () => undefined, openKey: undefined, toggle: () => {} };
type Said = { by: string; kind: 'agent' | 'permission' };
let root: Root;

function Lines({ snapshot }: { snapshot: ConversationSnapshot }) {
  const room = roomView(snapshot, null);
  return <WorkingLines snapshot={snapshot} room={room} steps={noSteps} clock={useTurnClock(snapshot, room)} statusId="status" />;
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
