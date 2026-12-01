import { describe, expect, it, vi, afterEach } from 'vitest';
import { ApiError } from '../../lib/api/client.js';
import {
  clearDocumentDraftStore,
  DocumentConflictError,
  DocumentDraftSync,
  getWorkspaceDocumentDrafts,
  isManagedReadOnlyItem,
  parseDocumentConflict,
  resolveNewDocumentPath,
  resolveNewFolderPath,
  saveDocument,
  setWorkspaceDocumentDrafts,
  suggestCopyPath,
  suggestNumberedPath,
  uploadDocument,
  validateUploadFile,
} from './documentMutations.js';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('documentMutations path helpers', () => {
  it('resolves new document paths and auto-appends .md when no extension is provided', () => {
    expect(resolveNewDocumentPath('', 'release-notes')).toEqual({
      ok: true,
      path: 'release-notes.md',
      folder: '',
      fileName: 'release-notes.md',
      autoAppendedMd: true,
    });
    expect(resolveNewDocumentPath('design/plans/', 'api-v2')).toEqual({
      ok: true,
      path: 'design/plans/api-v2.md',
      folder: 'design/plans',
      fileName: 'api-v2.md',
      autoAppendedMd: true,
    });
    expect(resolveNewDocumentPath('design', 'sub/page.html')).toEqual({
      ok: true,
      path: 'design/sub/page.html',
      folder: 'design/sub',
      fileName: 'page.html',
      autoAppendedMd: false,
    });
    expect(resolveNewDocumentPath('', 'spec.json')).toEqual({
      ok: true,
      path: 'spec.json',
      folder: '',
      fileName: 'spec.json',
      autoAppendedMd: false,
    });
    expect(resolveNewDocumentPath('.claude', 'notes')).toEqual({
      ok: true,
      path: '.claude/notes.md',
      folder: '.claude',
      fileName: 'notes.md',
      autoAppendedMd: true,
    });
  });

  it('rejects hidden, traversal, binary, unsupported, and guarded filenames', () => {
    expect(resolveNewDocumentPath('', '')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'folder/')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', '.env')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', '.md')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', '../escape.md')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('.git', 'notes.md')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'C:/bad.md')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'tool.exe')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'shot.png')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'AGENTS.md')).toMatchObject({ ok: false });
    expect(resolveNewDocumentPath('', 'contextspace-plan.json')).toMatchObject({ ok: false });
    // Nested AGENTS.md inside a folder is normal documentation
    expect(resolveNewDocumentPath('docs', 'AGENTS.md')).toMatchObject({
      ok: true,
      path: 'docs/AGENTS.md',
    });
  });

  it('resolves new folder paths safely', () => {
    expect(resolveNewFolderPath('', 'design/drafts')).toEqual({ ok: true, folder: 'design/drafts' });
    expect(resolveNewFolderPath('design', '2026/q4')).toEqual({ ok: true, folder: 'design/2026/q4' });
    expect(resolveNewFolderPath('', '')).toMatchObject({ ok: false });
    expect(resolveNewFolderPath('', '../escape')).toMatchObject({ ok: false });
    expect(resolveNewFolderPath('', '.git')).toMatchObject({ ok: false });
    expect(resolveNewFolderPath('', 'node_modules')).toMatchObject({ ok: false });
  });

  it('suggests non-colliding copy and numbered paths', () => {
    expect(suggestCopyPath('notes.md')).toBe('notes-copy.md');
    expect(suggestCopyPath('design/notes.md')).toBe('design/notes-copy.md');
    expect(suggestCopyPath('design/v1.spec.md')).toBe('design/v1.spec-copy.md');
    expect(suggestCopyPath('notes.md', new Set(['notes-copy.md']))).toBe('notes-copy-2.md');
    expect(suggestCopyPath('notes.md', new Set(['notes-copy.md', 'notes-copy-2.md']))).toBe('notes-copy-3.md');

    expect(suggestNumberedPath('notes.md')).toBe('notes-2.md');
    expect(suggestNumberedPath('design/notes.md', new Set(['design/notes-2.md']))).toBe('design/notes-3.md');
    expect(suggestNumberedPath('README')).toBe('README-2');
  });

  it('validates upload files for extension, hidden names, and size limits', () => {
    expect(validateUploadFile({ name: 'notes.md', size: 100 })).toEqual({ ok: true, fileName: 'notes.md' });
    expect(validateUploadFile({ name: 'C:\\fakepath\\chart.png', size: 2048 })).toEqual({ ok: true, fileName: 'chart.png' });
    expect(validateUploadFile({ name: 'app.exe', size: 10 })).toMatchObject({ ok: false });
    expect(validateUploadFile({ name: '.env', size: 10 })).toMatchObject({ ok: false });
    expect(validateUploadFile({ name: 'huge.md', size: 1024 * 1024 + 1 })).toMatchObject({ ok: false });
    expect(validateUploadFile({ name: 'huge.pdf', size: 25 * 1024 * 1024 + 1 })).toMatchObject({ ok: false });
  });

  it('identifies managed read-only items without misclassifying binary files', () => {
    expect(isManagedReadOnlyItem({ path: 'AGENTS.md', kind: 'markdown', editable: false })).toBe(true);
    expect(isManagedReadOnlyItem({ path: 'PLAN.md', kind: 'markdown', editable: false })).toBe(true);
    expect(isManagedReadOnlyItem({ path: 'PLAN.md', kind: 'markdown', editable: true })).toBe(false);
    expect(isManagedReadOnlyItem({ path: 'shot.png', kind: 'image', editable: false })).toBe(false);
  });
});

describe('documentMutations conflict parsing & API helpers', () => {
  it('parses 409 CONFLICT and ALREADY_EXISTS responses into DocumentConflictError', async () => {
    const conflictBody = {
      error: '"notes.md" changed on disk while you were editing.',
      code: 'CONFLICT',
      currentRevision: 'a'.repeat(64),
      currentContent: '# From disk',
      currentModifiedAt: '2026-11-25T12:00:00.000Z',
    };
    const apiErr = new ApiError(conflictBody.error, 409, conflictBody);
    expect(parseDocumentConflict(apiErr)).toEqual({
      code: 'CONFLICT',
      currentRevision: 'a'.repeat(64),
      currentContent: '# From disk',
      currentModifiedAt: '2026-11-25T12:00:00.000Z',
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify(conflictBody), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(
      saveDocument('demo', { name: 'notes.md', content: '# Mine', expectedRevision: 'b'.repeat(64) }),
    ).rejects.toBeInstanceOf(DocumentConflictError);

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Exists', code: 'ALREADY_EXISTS', currentRevision: null }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const file = new File(['hello'], 'notes.md', { type: 'text/markdown' });
    await expect(uploadDocument('demo', { file, folder: 'design' })).rejects.toMatchObject({
      name: 'DocumentConflictError',
      code: 'ALREADY_EXISTS',
      currentRevision: null,
    });
  });

  it('persists workspace drafts, keeps snapshots independent, and drops closed clean drafts', () => {
    clearDocumentDraftStore();
    expect(getWorkspaceDocumentDrafts('ws-a')).toBeNull();

    const aliasedDraft = {
      editing: true,
      dirty: true,
      draft: '# Reader draft',
      baseContent: '# Plan',
      baseRevision: 'rev-2',
      baseModifiedAt: '2026-11-29T12:00:00Z',
    };
    setWorkspaceDocumentDrafts('ws-a', {
      folder: 'design/plans',
      query: 'example',
      showEvidence: true,
      opener: { path: 'design/plans/example.md', section: 'search' },
      openPath: 'PLAN.md',
      readerDrafts: {
        'PLAN.md': aliasedDraft,
        'clean.md': { editing: false, dirty: false, draft: 'clean', baseContent: 'clean' },
      },
    });

    expect(getWorkspaceDocumentDrafts('ws-b')).toBeNull();
    const restored = getWorkspaceDocumentDrafts('ws-a');
    expect(restored).toEqual({
      folder: 'design/plans',
      query: 'example',
      showEvidence: true,
      opener: { path: 'design/plans/example.md', section: 'search' },
      openPath: 'PLAN.md',
      readerDrafts: { 'PLAN.md': aliasedDraft },
    });
    aliasedDraft.draft = 'Mutated the incoming object';
    restored!.readerDrafts['PLAN.md']!.draft = 'Mutated the outgoing object';
    restored!.opener!.section = 'Mutated the outgoing opener';
    expect(getWorkspaceDocumentDrafts('ws-a')?.opener?.section).toBe('search');
    expect(getWorkspaceDocumentDrafts('ws-a')?.readerDrafts['PLAN.md']?.draft).toBe('# Reader draft');

    setWorkspaceDocumentDrafts('ws-b', {
      folder: '',
      query: '',
      showEvidence: false,
      opener: null,
      openPath: 'README.md',
      readerDrafts: { 'README.md': { editing: true, dirty: false, draft: '# B', baseContent: '# B' } },
    });
    setWorkspaceDocumentDrafts('ws-a', { folder: 'design/plans', query: '', showEvidence: false, opener: null, openPath: null, readerDrafts: {} });
    expect(getWorkspaceDocumentDrafts('ws-a')).toBeNull();
    expect(getWorkspaceDocumentDrafts('ws-b')?.readerDrafts['README.md']?.draft).toBe('# B');
    clearDocumentDraftStore('ws-b');
    expect(getWorkspaceDocumentDrafts('ws-b')).toBeNull();
    clearDocumentDraftStore();
  });
});

describe('local draft synchronization', () => {
  const clean = { editing: false, dirty: false, draft: 'Original', baseContent: 'Original' };
  const draft = { ...clean, editing: true, dirty: true, draft: 'Unsaved text', baseRevision: 'original' };
  const json = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
  const conflict = (currentDraftRevision: number, retired: boolean) => json({ currentDraftRevision, retired }, 409);

  it('hydrates recovered text and retires only the acknowledged draft revision', async () => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ drafts: [{ ...draft, name: 'note.md', draftRevision: 7, updatedAt: '2026-12-01' }] }))
      .mockResolvedValueOnce(json({ draftRevision: 8 }))
      .mockResolvedValueOnce(json({ deleted: true, currentDraftRevision: 9 }));
    const sync = new DocumentDraftSync('workspace');
    const received = await sync.load();
    expect(received['note.md']).toMatchObject({ ...draft, recovered: true, draftRevision: 7 });
    sync.observe('note.md', received['note.md']!);
    sync.flushAll();
    expect(fetchDraft).toHaveBeenCalledTimes(1);

    sync.observe('note.md', { ...draft, draft: 'More edits' });
    sync.flushAll();
    expect(fetchDraft.mock.calls[1]?.[1]).toMatchObject({ method: 'PUT', keepalive: true });
    expect(JSON.parse(String(fetchDraft.mock.calls[1]?.[1]?.body))).toMatchObject({ expectedDraftRevision: 7, draft: 'More edits' });
    sync.observe('note.md', clean);
    await vi.waitFor(() => expect(fetchDraft).toHaveBeenCalledTimes(3));
    expect(fetchDraft.mock.calls[2]?.[0]).toContain('name=note.md&expectedDraftRevision=8');
  });

  it('keeps new typing while local storage is unavailable and clears the error after retry', async () => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ error: 'Unavailable' }, 503))
      .mockResolvedValueOnce(json({ draftRevision: 1 }));
    const sync = new DocumentDraftSync('workspace');
    sync.observe('note.md', draft);
    sync.flushAll();
    await vi.waitFor(() => expect(sync.errorFor('note.md')).toBe('storage'));
    sync.observe('note.md', { ...draft, draft: 'Unsaved text and more' });
    sync.flushAll();
    await vi.waitFor(() => expect(sync.errorFor('note.md')).toBeUndefined());
    expect(JSON.parse(String(fetchDraft.mock.calls[1]?.[1]?.body))).toMatchObject({ draft: 'Unsaved text and more' });
  });

  it.each([false, true])('clears a storage warning when returning to the acknowledged text (stored draft: %s)', async (hasDraft) => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({
      drafts: hasDraft ? [{ ...draft, name: 'note.md', draftRevision: 7 }] : [],
    })).mockResolvedValueOnce(json({ error: 'Unavailable' }, 503));
    const sync = new DocumentDraftSync('workspace');
    const onChange = vi.fn();
    sync.subscribe(onChange);
    await sync.load();
    sync.observe('note.md', { ...draft, draft: 'Could not be stored' });
    sync.flushAll();
    await vi.waitFor(() => expect(sync.errorFor('note.md')).toBe('storage'));
    sync.observe('note.md', hasDraft ? draft : clean);
    sync.flushAll();
    expect(sync.errorFor('note.md')).toBeUndefined();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(fetchDraft).toHaveBeenCalledTimes(2);
  });

  it('immediately flushes the latest text when leaving during an unacknowledged write', async () => {
    let finish!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { finish = resolve; });
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce(json({ draftRevision: 1 }));
    const sync = new DocumentDraftSync('workspace');
    sync.observe('note.md', draft);
    await vi.waitFor(() => expect(fetchDraft).toHaveBeenCalledTimes(1));
    const first = JSON.parse(String(fetchDraft.mock.calls[0]?.[1]?.body));

    sync.observe('note.md', { ...draft, draft: 'Latest before leaving' });
    sync.flushAll();
    expect(fetchDraft).toHaveBeenCalledTimes(2);
    expect(fetchDraft.mock.calls[1]?.[1]?.keepalive).toBe(true);
    expect(JSON.parse(String(fetchDraft.mock.calls[1]?.[1]?.body))).toMatchObject({
      draft: 'Latest before leaving', expectedDraftRevision: 0, pendingWriteId: first.writeId,
    });
    finish(json({ currentDraftRevision: 1 }, 409));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sync.errorFor('note.md')).toBeUndefined();
  });

  it('does not adopt a newer window\'s fence even after the local text is saved or discarded', async () => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ drafts: [{ ...draft, name: 'note.md', draftRevision: 7 }] }))
      .mockResolvedValueOnce(json({ currentDraftRevision: 8 }, 409));
    const sync = new DocumentDraftSync('workspace');
    await sync.load();
    sync.observe('note.md', { ...draft, draft: 'Stale edits' });
    sync.flushAll();
    await vi.waitFor(() => expect(sync.errorFor('note.md')).toBe('stale'));
    sync.observe('note.md', clean);
    sync.flushAll();
    expect(fetchDraft).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])('clears a stale session on exit and protects newer drafts (retired: %s)', async (retired) => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ drafts: [{ ...draft, name: 'note.md', draftRevision: 7 }] }))
      .mockResolvedValueOnce(conflict(8, retired))
      .mockResolvedValueOnce(conflict(8, retired))
      .mockResolvedValueOnce(json({ draftRevision: 9 }));
    const sync = new DocumentDraftSync('workspace');
    await sync.load();
    sync.observe('note.md', { ...draft, draft: 'Superseded edits' });
    sync.flushAll();
    await vi.waitFor(() => expect(sync.errorFor('note.md')).toBe('stale'));
    expect(fetchDraft).toHaveBeenCalledTimes(2);
    sync.observe('note.md', { ...clean, editing: true });
    expect(sync.errorFor('note.md')).toBe('stale');
    sync.observe('note.md', clean);
    expect(sync.errorFor('note.md')).toBeUndefined();
    expect(fetchDraft).toHaveBeenCalledTimes(2);

    sync.observe('note.md', { ...draft, draft: 'New edit session' });
    sync.flushAll();
    await vi.waitFor(() => {
      expect(fetchDraft).toHaveBeenCalledTimes(retired ? 4 : 3);
      expect(sync.errorFor('note.md')).toBe(retired ? undefined : 'stale');
    });
    expect(fetchDraft.mock.calls.slice(1).every(([, options]) => options?.method === 'PUT')).toBe(true);
    if (retired) {
      expect(JSON.parse(String(fetchDraft.mock.calls[3]?.[1]?.body)))
        .toMatchObject({ expectedDraftRevision: 8, draft: 'New edit session' });
    }
  });

  it.each([false, true])('only adopts a newer tombstone once in an idle window (retry conflicts: %s)', async (retryConflicts) => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ drafts: [], retiredRevisions: {} }))
      .mockResolvedValueOnce(conflict(2, true))
      .mockResolvedValueOnce(retryConflicts ? conflict(4, true) : json({ draftRevision: 3 }));
    const sync = new DocumentDraftSync('workspace');
    await sync.load();
    sync.observe('note.md', draft);
    sync.flushAll();
    await vi.waitFor(() => {
      expect(fetchDraft).toHaveBeenCalledTimes(3);
      expect(sync.errorFor('note.md')).toBe(retryConflicts ? 'stale' : undefined);
    });
    expect(JSON.parse(String(fetchDraft.mock.calls[1]?.[1]?.body))).toMatchObject({ expectedDraftRevision: 0 });
    expect(JSON.parse(String(fetchDraft.mock.calls[2]?.[1]?.body))).toMatchObject({ expectedDraftRevision: 2, draft: draft.draft });
    sync.flushAll();
    expect(fetchDraft).toHaveBeenCalledTimes(3);
  });

  it.each([false, true])('skips retry and clears a conflict arriving after a clean exit (retired: %s)', async (retired) => {
    let finish!: (response: Response) => void;
    const fetchDraft = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const sync = new DocumentDraftSync('workspace');
    sync.observe('note.md', draft);
    sync.flushAll();
    sync.observe('note.md', clean);
    finish(conflict(2, retired));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sync.errorFor('note.md')).toBeUndefined();
    expect(fetchDraft).toHaveBeenCalledTimes(1);
  });

  it('does not retry a stale DELETE or carry its conflict into a new edit', async () => {
    const fetchDraft = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(json({ drafts: [{ ...draft, name: 'note.md', draftRevision: 1 }] }))
      .mockResolvedValueOnce(conflict(2, true));
    const sync = new DocumentDraftSync('workspace');
    await sync.load();
    sync.observe('note.md', clean);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(sync.errorFor('note.md')).toBeUndefined();
    expect(fetchDraft).toHaveBeenCalledTimes(2);
    expect(fetchDraft.mock.calls[1]?.[1]?.method).toBe('DELETE');
  });
});
