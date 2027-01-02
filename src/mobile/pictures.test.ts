import { expect, it } from 'vitest';
import type { OpenChat } from './chats.js';
import { picturesOf } from './pictures.js';

type Entry = OpenChat['entries'][number] & { by?: string };
const says = (text: string, by = 'a'): Entry => ({ kind: 'agent', text, by });
const step = (paths: string[], tool = 'edit', by = 'a', status = 'completed'): Entry => ({ kind: 'activity', tool, status, paths, by });
const asks: Entry = { kind: 'user', text: 'Next' };
const of = (entries: Entry[], written = true) => Object.fromEntries(picturesOf({
  id: 'c', entries, room: { participants: [], pendingHops: [], entryMeta: entries.map(({ by }, index) => ({ entryId: `e${index}`, createdAt: index, ...(by ? { participantId: by } : {}) })) },
}, '/ws', written));

it('finds the pictures a reply shows, by relative, absolute and encoded names', () => {
  expect(of([says('![A](out/a.png) ![B](/ws/out/my%20b.jpg) ![C](<out/c d.svg>) ![A](out/a.png)')])).toEqual({
    e0: { shown: [{ href: 'out/a.png', path: 'out/a.png' }, { href: '/ws/out/my%20b.jpg', path: 'out/my b.jpg' }, { href: 'out/c d.svg', path: 'out/c d.svg' }], below: [] },
  });
});

it('leaves out what is outside the workspace, on the web, in code or no picture', () => {
  expect(of([says('![A](/tmp/a.png) ![B](../b.png) ![C](https://example.com/c.png) ![D](data:image/png;base64,AA) `![E](e.png)` [F](src/f.ts) ![G](.env)')])).toEqual({});
});

it('puts a picture that is linked or was written below the last reply of its agent in that turn', () => {
  expect(of([asks, says('I start.'), step(['/ws/one.svg', '/ws/app.ts']), says('Busy.', 'b'), says('See [the shot](shots/two.png).'), asks, step(['three.svg']), says('Done.')])).toEqual({
    e4: { shown: [], below: ['one.svg', 'shots/two.png'] }, e7: { shown: [], below: ['three.svg'] },
  });
  // No reply yet: it waits, since a message of its own would be one the computer does not know.
  expect(of([asks, step(['one.svg'])])).toEqual({});
});

it('shows one picture once, and not one that was removed or failed', () => {
  expect(of([step(['one.svg', 'gone.svg']), step(['gone.svg'], 'delete'), step(['bad.svg'], 'edit', 'a', 'failed'), says('![One](one.svg) and [one](one.svg)')])).toEqual({
    e3: { shown: [{ href: 'one.svg', path: 'one.svg' }], below: [] },
  });
});

it('says nothing of what a step wrote to a phone that may not see the steps', () => {
  expect(of([step(['secret.svg']), says('See [this](shown.png).')], false)).toEqual({ e1: { shown: [], below: ['shown.png'] } });
});
