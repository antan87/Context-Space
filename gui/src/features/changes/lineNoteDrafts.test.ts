import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const file = { repo: '/work/repo', path: 'src/calc.ts' };
const anchor = { ...file, side: 'modified' as const, line: 10, endLine: 12, revision: 'old' };

beforeEach(() => {
  vi.resetModules();
  const storage = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal('window', {});
});
afterEach(() => vi.unstubAllGlobals());

it('keys line drafts by repo, path, side, both line endpoints and revision', async () => {
  const { lineNoteDraftKey: key } = await import('./lineNoteDrafts.js');
  const variants = [
    { ...anchor, repo: '/elsewhere/repo' },
    { ...anchor, path: 'lib/calc.ts' },
    { ...anchor, side: 'original' as const },
    { ...anchor, line: 11 },
    { ...anchor, endLine: 13 },
    { ...anchor, revision: 'new' },
  ];
  expect(new Set([key(anchor), ...variants.map(key)]).size).toBe(7);
  expect(key({ ...anchor })).toBe(key(anchor));
});

it('reloads a draft only in its own workspace even with the same repo and path', async () => {
  const first = await import('./lineNoteDrafts.js');
  first.editLineNoteDraft('/ws/a', anchor, 'Keep this note');
  vi.resetModules();
  const next = await import('./lineNoteDrafts.js');
  expect(next.lineNoteDraftStore.state('/ws/b').drafts).toEqual({});
  expect(next.lineNoteDraftStore.state('/ws/a').drafts[next.lineNoteDraftKey(anchor)]).toEqual({
    anchor, text: 'Keep this note',
  });
});

it('offers a previous revision separately and restores it only onto the chosen hunk', async () => {
  const { editLineNoteDraft, lineNoteDraftStore, lineNoteDraftKey, partitionLineNoteDrafts, restoreLineNoteDraft } = await import('./lineNoteDrafts.js');
  const current = { ...anchor, line: 20, endLine: 22, revision: 'new' };
  const draft = { anchor, text: 'Keep this note' };
  editLineNoteDraft('/ws/a', anchor, draft.text);
  const state = () => lineNoteDraftStore.state('/ws/a').drafts;
  expect(partitionLineNoteDrafts(state(), file, 'new')).toEqual({ current: [], older: [draft] });
  expect(state()[lineNoteDraftKey(current)]).toBeUndefined();
  editLineNoteDraft('/ws/a', current, 'Another note');
  expect(restoreLineNoteDraft('/ws/a', anchor, current)).toBe(false);
  expect(state()[lineNoteDraftKey(current)]?.text).toBe('Another note');
  editLineNoteDraft('/ws/a', current, '');
  expect(restoreLineNoteDraft('/ws/a', anchor, current)).toBe(true);
  expect(partitionLineNoteDrafts(state(), file, 'new')).toEqual({
    current: [{ anchor: current, text: draft.text }], older: [],
  });
});

it('clears only the saved note that was successfully sent, preserving a newer edit', async () => {
  const { editLineNoteDraft, lineNoteDraftStore, lineNoteDraftKey, clearSentLineNoteDraft } = await import('./lineNoteDrafts.js');
  const state = () => lineNoteDraftStore.state('/ws/a').drafts;
  const key = lineNoteDraftKey(anchor);
  editLineNoteDraft('/ws/a', anchor, 'First');
  const sent = state()[key];
  editLineNoteDraft('/ws/a', anchor, 'Second');
  clearSentLineNoteDraft('/ws/a', sent);
  expect(state()[key]?.text).toBe('Second');
  clearSentLineNoteDraft('/ws/a', state()[key]);
  vi.resetModules();
  const next = await import('./lineNoteDrafts.js');
  expect(next.lineNoteDraftStore.state('/ws/a').drafts).toEqual({});
});

it('drops an old diff and revision if the workspace or file changes while loading', async () => {
  const { prepareReviewDiff } = await import('./reviewDiff.js');
  const controller = new AbortController();
  const load = prepareReviewDiff({ diff: '@@ -1 +1 @@\n-a\n+b' }, controller.signal);
  controller.abort();
  expect(await load).toBeNull();
  const current = await prepareReviewDiff({ diff: '@@ -1 +1 @@\n-a\n+c' }, new AbortController().signal);
  expect(current?.revision).toBeTruthy();
});
