import { describe, expect, it } from 'vitest';
import { applyChanges, changesBetween, type Change } from './conversation-changes.js';

/** What the server does to a copy that a page has: work out the changes, send them as text, and apply that text. */
function send<T>(seen: T, now: T): { seen: T; bytes: number; changes: Change[] } {
  const message = JSON.stringify(changesBetween(seen, now));
  const changes = JSON.parse(message) as Change[];
  return { seen: applyChanges(seen, changes), bytes: message.length, changes };
}
const plain = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const chat = (messages: number) => ({
  id: 'room', status: 'working', turnId: 'turn' as string | undefined,
  entries: Array.from({ length: messages }, (_, n) => ({ kind: n % 2 ? 'agent' : 'user', text: `Message ${n} ${'words '.repeat(150)}` })),
  room: { participants: [{ id: 'a', memoryTokens: 10 }], entryMeta: Array.from({ length: messages }, (_, n) => ({ entryId: `e${n}`, createdAt: n })) },
});

describe('what changed in a chat', () => {
  it.each([10, 100, 1_000])('sends one more character in a few bytes with %i messages', (messages) => {
    const live = chat(messages);
    const before = plain(live);
    live.entries.at(-1)!.text += 'x';
    const { seen, bytes } = send(before, live);
    expect(seen).toEqual(plain(live));
    expect(bytes).toBeLessThan(200);
  });

  it('sends a new message, a removed one and a changed one without the messages around them', () => {
    const live = chat(1_000);
    let seen = plain(live);
    const step = (edit: () => void) => {
      edit();
      const sent = send(seen, live);
      seen = sent.seen;
      expect(seen).toEqual(plain(live));
      expect(sent.bytes).toBeLessThan(500);
    };
    step(() => { live.entries.at(-1)!.text += ' The end.'; live.entries.push({ kind: 'user', text: 'Next' }); live.room.entryMeta.push({ entryId: 'new', createdAt: 1 }); });
    step(() => { live.entries.splice(400, 1); live.room.entryMeta.splice(400, 1); });
    step(() => { live.entries[10] = { kind: 'notice', text: 'Stopped' }; });
    step(() => { live.turnId = undefined; live.status = 'ready'; });
    step(() => { live.turnId = 'later'; live.room.participants[0]!.memoryTokens = 20; });
  });

  it('leaves everything that did not change the same object, so only new messages are drawn again', () => {
    const live = chat(5);
    const before = plain(live);
    live.entries[4]!.text += '!';
    const { seen } = send(before, live);
    expect(seen).not.toBe(before);
    expect(seen.entries.slice(0, 4).every((entry, index) => entry === before.entries[index])).toBe(true);
    expect(seen.room).toBe(before.room);
    expect(before.entries[4]!.text).not.toMatch(/!$/);
    expect(send(seen, live).changes).toEqual([]);
  });

  it('refuses a change that does not fit instead of showing a wrong chat', () => {
    const copy = chat(2);
    const misfits: Change[] = [
      { at: ['entries', 2, 'text'], add: 'x' }, { at: ['entries', 0], add: 'x' }, { at: ['status', 'gone'], set: 1 },
      { at: ['entries'], splice: [1, 5, []] }, { at: ['entries'], drop: 'text' },
    ];
    for (const change of misfits) expect(() => applyChanges(copy, [change])).toThrow('does not fit');
  });

  it('ends with the same copy whatever happens in between', () => {
    // A fixed sequence of random edits on a nested value: lists that grow, shrink and move, fields that come and go.
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48_271) % 2_147_483_647) % below;
    const value = (depth: number): unknown => {
      const kind = random(depth > 2 ? 4 : 6);
      if (kind === 0) return random(5);
      if (kind === 1) return random(2) === 0;
      if (kind === 2) return null;
      if (kind === 3) return 'ab__proto__'.slice(0, random(12));
      if (kind === 4) return Array.from({ length: random(5) }, () => value(depth + 1));
      return Object.fromEntries(Array.from({ length: random(4) }, () => [['a', 'b', 'length', '0'][random(4)]!, random(6) ? value(depth + 1) : undefined]));
    };
    const edit = (node: unknown, depth = 0): unknown => {
      if (typeof node === 'string' && random(2)) return node + 'c';
      if (depth && random(4) === 0) return value(depth);
      if (Array.isArray(node)) {
        const list = node.map((item) => (random(3) ? item : edit(item, depth + 1)));
        if (random(3) === 0) list.splice(random(list.length + 1), random(3), ...Array.from({ length: random(3) }, () => value(depth + 1)));
        return list;
      }
      if (typeof node === 'object' && node) return Object.fromEntries(Object.entries(node).filter(() => random(6)).map(([key, item]) => [key, random(3) ? item : edit(item, depth + 1)]));
      return node;
    };
    let live: unknown = { a: [value(1), value(1)], b: value(1) };
    let seen = plain(live);
    for (let n = 0; n < 5_000; n++) {
      live = random(50) ? edit(live) : { a: [value(1), value(1), value(1)], b: value(1) };
      seen = send(seen, live).seen;
      expect(seen).toEqual(plain(live));
    }
  });
});
