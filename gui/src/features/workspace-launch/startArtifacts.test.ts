import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DocumentConflictError } from '../documents/documentMutations.js';
import { StartArtifactsStore, parseLink, startArtifactsNote, withFiles, withLink, type StartArtifactsApi, type StartArtifactsJob, type StartArtifactsKeep } from './startArtifacts.js';

const file = (name: string, text = name, lastModified = 1) => new File([text], name, { lastModified });
const names = (artifacts: { name: string }[]) => artifacts.map((artifact) => artifact.name);
/** What a browser keeps: the last save of each job, also for the next page. */
function memory(): StartArtifactsKeep & { saved: Map<string, StartArtifactsJob> } {
  const saved = new Map<string, StartArtifactsJob>();
  return {
    saved,
    save: async (job) => { saved.set(job.workspaceId, structuredClone(job)); },
    forget: async (workspaceId) => { saved.delete(workspaceId); },
    load: async () => [...saved.values()],
  };
}

describe('the list of artifacts', () => {
  it('lists the same file once and numbers another file of the same name', () => {
    const first = withFiles([], [file('brief.md'), file('brief.md')]);
    expect(names(first.artifacts)).toEqual(['brief.md']);
    expect(names(withFiles(first.artifacts, [file('Brief.md', 'another text')]).artifacts)).toEqual(['brief.md', 'Brief-2.md']);
  });

  it('says which files cannot be added and keeps the others', () => {
    const { artifacts, problems } = withFiles([], [file('tool.exe'), file('.env'), file('plan.pdf')]);
    expect(names(artifacts)).toEqual(['plan.pdf']);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain('tool.exe');
  });

  it('accepts web links only, with or without https://', () => {
    expect(parseLink('example.com/tickets/4')).toBe('https://example.com/tickets/4');
    expect(parseLink('localhost:3000/a')).toBe('https://localhost:3000/a');
    for (const bad of ['', 'two words', 'word', 'javascript:alert(1)', 'file:///etc/passwd', 'https://me:secret@example.com']) expect(parseLink(bad), bad).toBeNull();
    const once = withLink([], 'https://example.com/a');
    expect(withLink(once, 'https://example.com/a')).toHaveLength(1);
  });

  it('names every file and link for the AI', () => {
    const note = startArtifactsNote(withLink(withFiles([], [file('brief.md')]).artifacts, 'https://example.com/a'));
    expect(note).toContain('- artifacts/brief.md');
    expect(note).toContain('- <https://example.com/a>');
  });
});

describe('adding them to the workspace', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const two = () => withLink(withFiles([], [file('a.md'), file('b.md')]).artifacts, 'https://example.com/a');

  it('sends one file at a time and then tells the AI once', async () => {
    let open = 0;
    let most = 0;
    const upload = vi.fn(async () => { most = Math.max(most, open += 1); await Promise.resolve(); open -= 1; });
    const addNote = vi.fn(async () => {});
    const store = new StartArtifactsStore({ upload, addNote }, memory());
    await store.add('w', two());
    expect(most).toBe(1);
    expect(upload).toHaveBeenCalledTimes(2);
    expect(addNote).toHaveBeenCalledTimes(1);
    expect(store.snapshot()[0]).toMatchObject({ running: false, items: [{ state: 'added' }, { state: 'added' }, { state: 'added' }] });
  });

  it('keeps a failure with its reason; Try again sends only that file and names only it', async () => {
    const upload = vi.fn(async (_id: string, _file: File, name: string) => { if (name === 'b.md' && upload.mock.calls.length === 2) throw new Error('No room on the disk'); });
    const addNote = vi.fn<StartArtifactsApi['addNote']>(async () => {});
    const store = new StartArtifactsStore({ upload, addNote }, memory());
    await store.add('w', two());
    expect(store.snapshot()[0]!.items[1]).toMatchObject({ state: 'failed', error: 'No room on the disk' });
    expect(addNote.mock.calls[0]![2]).not.toContain('b.md');
    await store.retry('w');
    expect(upload).toHaveBeenCalledTimes(3);
    expect(addNote.mock.calls[1]![2]).toContain('b.md');
    expect(addNote.mock.calls[1]![2]).not.toContain('a.md');
    expect(store.snapshot()[0]!.items.every((item) => item.state === 'added')).toBe(true);
  });

  it('takes "already there" as saved only after a try that may have saved it', async () => {
    const taken = () => new DocumentConflictError('exists', { code: 'ALREADY_EXISTS', currentRevision: null });
    const states = async (upload: StartArtifactsApi['upload']) => {
      const store = new StartArtifactsStore({ upload, addNote: async () => {} }, memory());
      await store.add('w', withFiles([], [file('a.md')]).artifacts);
      const first = store.snapshot()[0]!.items[0]!.state;
      await store.retry('w');
      return [first, store.snapshot()[0]!.items[0]!.state];
    };
    expect(await states(vi.fn().mockRejectedValueOnce(new Error('Connection lost')).mockRejectedValue(taken()))).toEqual(['failed', 'added']);
    // Someone else made a file of that name: it never becomes ours.
    expect(await states(vi.fn().mockRejectedValue(taken()))).toEqual(['failed', 'failed']);
  });

  it('forgets a finished job by itself, also when nobody looks, and keeps one that failed', async () => {
    const store = new StartArtifactsStore({ upload: async (id) => { if (id === 'bad') throw new Error('No room on the disk'); }, addNote: async () => {} }, memory());
    await store.add('good', two());
    await store.add('bad', two());
    vi.advanceTimersByTime(60_000);
    expect(store.snapshot().map((job) => job.workspaceId)).toEqual(['bad']);
  });

  it('says when the AI was not told, and tells it on Try again without sending the files twice', async () => {
    const upload = vi.fn(async () => {});
    const addNote = vi.fn(async () => {}).mockRejectedValueOnce(new Error('Changed elsewhere'));
    const store = new StartArtifactsStore({ upload, addNote }, memory());
    await store.add('w', two());
    expect(store.snapshot()[0]!.noteError).toBe('Changed elsewhere');
    await store.retry('w');
    expect(store.snapshot()[0]!.noteError).toBeUndefined();
    expect(upload).toHaveBeenCalledTimes(2);
    // The first note can have arrived without its answer: the same id lets the server see that it is the same one.
    const [first, second] = addNote.mock.calls as unknown as Parameters<StartArtifactsApi['addNote']>[];
    expect(second).toEqual(first);
  });
});

describe('after a reload', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });
  const taken = () => new DocumentConflictError('exists', { code: 'ALREADY_EXISTS', currentRevision: null });
  /** A request the page was closed on: its answer never comes. */
  const never = () => new Promise<never>(() => {});
  const nextPage = async (keep: StartArtifactsKeep, api: StartArtifactsApi) => {
    const store = new StartArtifactsStore(api, keep);
    for (const job of await store.restore()) if (job.running) await store.resume(job.workspaceId);
    return store;
  };

  it('goes on with the file it was at, which can be there already, and the ones after it', async () => {
    const keep = memory();
    const before = vi.fn<StartArtifactsApi['upload']>(async (_id, _file, name) => { if (name === 'b.md') await never(); });
    void new StartArtifactsStore({ upload: before, addNote: async () => {} }, keep).add('w', withFiles([], [file('a.md'), file('b.md'), file('c.md')]).artifacts);
    await vi.waitFor(() => expect(before).toHaveBeenCalledTimes(2));

    const upload = vi.fn<StartArtifactsApi['upload']>(async (_id, _file, name) => { if (name === 'b.md') throw taken(); });
    const addNote = vi.fn<StartArtifactsApi['addNote']>(async () => {});
    const store = await nextPage(keep, { upload, addNote });
    expect(upload.mock.calls.map(([, , name]) => name)).toEqual(['b.md', 'c.md']);
    expect(store.snapshot()[0]!.items.map((item) => item.state)).toEqual(['added', 'added', 'added']);
    expect(addNote).toHaveBeenCalledTimes(1);
    for (const name of ['a.md', 'b.md', 'c.md']) expect(addNote.mock.calls[0]![2]).toContain(name);
    expect(keep.saved.size).toBe(0);
  });

  it('sends the same note again when its answer was lost', async () => {
    const keep = memory();
    const before = vi.fn<StartArtifactsApi['addNote']>(never);
    void new StartArtifactsStore({ upload: async () => {}, addNote: before }, keep).add('w', withFiles([], [file('a.md')]).artifacts);
    await vi.waitFor(() => expect(before).toHaveBeenCalledTimes(1));
    const addNote = vi.fn<StartArtifactsApi['addNote']>(async () => {});
    await nextPage(keep, { upload: async () => {}, addNote });
    expect(addNote.mock.calls).toEqual(before.mock.calls);
  });

  it('still knows that a name was taken by another file', async () => {
    const keep = memory();
    const upload = vi.fn<StartArtifactsApi['upload']>().mockRejectedValueOnce(taken()).mockImplementation(never);
    const store = new StartArtifactsStore({ upload, addNote: async () => {} }, keep);
    await store.add('w', withFiles([], [file('a.md')]).artifacts);
    void store.retry('w');
    await vi.waitFor(() => expect(upload).toHaveBeenCalledTimes(2));
    const next = await nextPage(keep, { upload: async () => { throw taken(); }, addNote: async () => {} });
    expect(next.snapshot()[0]!.items[0]!.state).toBe('failed');
  });

  it('shows a failure again until the person has dealt with it', async () => {
    const keep = memory();
    const api = { upload: async () => { throw new Error('No room on the disk'); }, addNote: async () => {} };
    await new StartArtifactsStore(api, keep).add('w', withFiles([], [file('a.md')]).artifacts);
    const store = await nextPage(keep, api);
    expect(store.snapshot()).toMatchObject([{ running: false, kept: true, items: [{ state: 'failed', error: 'No room on the disk' }] }]);
    store.dismiss('w');
    expect(keep.saved.size).toBe(0);
  });

  it('adds them also when the browser cannot save them, and says that they are not kept', async () => {
    const full = { ...memory(), save: async () => { throw new Error('QuotaExceededError'); } };
    let kept: boolean | undefined;
    const store: StartArtifactsStore = new StartArtifactsStore({ upload: async () => { kept = store.snapshot()[0]!.kept; }, addNote: async () => {} }, full);
    await store.add('w', withFiles([], [file('a.md')]).artifacts);
    expect(kept).toBeFalsy();
    expect(store.snapshot()[0]!.items[0]!.state).toBe('added');
  });
});
