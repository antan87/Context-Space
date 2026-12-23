import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DOCUMENT_DRAFT_LIMIT, deleteDocumentDraft, listDocumentDrafts, saveDocumentDraft } from './document-drafts.js';

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let temp: string;
let root: string;
let brandHome: string;
const sample = { name: 'nested/notes.md', draft: 'My edits', baseContent: 'Base text', baseRevision: 'a'.repeat(64) };

beforeEach(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'document-drafts-'));
  root = path.join(temp, 'workspace');
  brandHome = path.join(temp, 'brand-home');
  await fs.mkdir(root);
  vi.stubEnv('CONTEXTSPACE_HOME', brandHome);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(temp, { recursive: true, force: true });
});

describe('workspace document drafts', () => {
  it('uses the canonical workspace path and leaves the workspace untouched', async () => {
    const second = path.join(temp, 'another-workspace');
    await fs.mkdir(second);
    const first = await saveDocumentDraft(path.join(root, '..', 'workspace'), sample);
    await saveDocumentDraft(second, { ...sample, draft: 'Different workspace' });
    expect((await listDocumentDrafts(root)).drafts).toEqual([{ ...sample, ...first }]);
    expect((await listDocumentDrafts(second)).drafts[0]?.draft).toBe('Different workspace');
    expect(await fs.readdir(root)).toEqual([]);

    const workspaceKey = createHash('sha256').update(await fs.realpath(root)).digest('hex');
    const folder = path.join(brandHome, 'document-drafts', workspaceKey);
    const [file] = await fs.readdir(folder);
    expect(file).toMatch(/^[a-f0-9]{64}\.json$/);
    if (process.platform !== 'win32') {
      expect((await fs.stat(path.dirname(folder))).mode & 0o777).toBe(0o700);
      expect((await fs.stat(folder)).mode & 0o777).toBe(0o700);
      expect((await fs.stat(path.join(folder, file!))).mode & 0o777).toBe(0o600);
    }
    expect(await deleteDocumentDraft(root, sample.name, first.draftRevision)).toMatchObject({ deleted: true });
    expect(await fs.readFile(path.join(folder, file!), 'utf8')).not.toContain('My edits');
    expect((await listDocumentDrafts(root)).drafts).toEqual([]);
  });

  it('serializes competing writes and fences changes even across deletion and recreation', async () => {
    const first = await saveDocumentDraft(root, sample);
    const results = await Promise.allSettled(['second', 'third'].map((draft) =>
      saveDocumentDraft(root, { ...sample, draft, expectedDraftRevision: first.draftRevision }),
    ));
    const current = (await listDocumentDrafts(root)).drafts[0]!;
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(current.draftRevision).toBe(first.draftRevision + 1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({
      reason: { currentDraftRevision: current.draftRevision, retired: false },
    });
    expect(await deleteDocumentDraft(root, sample.name, first.draftRevision)).toEqual({
      deleted: false, stale: true, currentDraftRevision: current.draftRevision,
    });
    const removed = await deleteDocumentDraft(root, sample.name, current.draftRevision);
    expect(await listDocumentDrafts(root)).toEqual({ drafts: [], retiredRevisions: { [sample.name]: removed.currentDraftRevision } });
    await expect(saveDocumentDraft(root, sample)).rejects.toMatchObject({
      currentDraftRevision: removed.currentDraftRevision, retired: true,
    });
    const reopened = await saveDocumentDraft(root, { ...sample, expectedDraftRevision: removed.currentDraftRevision });
    expect(reopened.draftRevision).toBeGreaterThan(current.draftRevision);
    expect(await deleteDocumentDraft(root, sample.name)).toMatchObject({ stale: true });
  });

  it('lets an unload flush pass its own pending write in either order without passing another window', async () => {
    const writeId = randomUUID();
    await saveDocumentDraft(root, { ...sample, writeId });
    await expect(saveDocumentDraft(root, { ...sample, pendingWriteId: randomUUID() }))
      .rejects.toMatchObject({ currentDraftRevision: 1 });
    expect(await deleteDocumentDraft(root, sample.name, 0, { pendingWriteId: randomUUID() }))
      .toMatchObject({ stale: true, currentDraftRevision: 1 });
    const later = await saveDocumentDraft(root, { ...sample, draft: 'Latest while closing', pendingWriteId: writeId });
    expect(later.draftRevision).toBe(2);
    expect((await listDocumentDrafts(root)).drafts).toEqual([{ ...sample, ...later, draft: 'Latest while closing' }]);

    const name = 'discarded.md';
    const discarded = await deleteDocumentDraft(root, name, 0, { pendingWriteId: writeId });
    expect(discarded).toMatchObject({ deleted: false, currentDraftRevision: 1 });
    await expect(saveDocumentDraft(root, { ...sample, name, writeId })).rejects.toMatchObject({ currentDraftRevision: 1 });
  });

  it('keeps the previous draft after a rename failure and permits a retry', async () => {
    const first = await saveDocumentDraft(root, sample);
    vi.mocked(fs.rename).mockRejectedValueOnce(new Error('rename failed'));
    const update = { ...sample, draft: 'Latest', expectedDraftRevision: first.draftRevision };
    await expect(saveDocumentDraft(root, update)).rejects.toThrow('rename failed');
    expect((await listDocumentDrafts(root)).drafts).toEqual([{ ...sample, ...first }]);
    expect(await saveDocumentDraft(root, update)).toMatchObject({ draftRevision: first.draftRevision + 1 });
  });

  it('rejects invalid names, guarded paths and oversized draft records', async () => {
    for (const name of ['../oops.md', '/absolute.md', 'a//b.md', 'a/./b.md', 'C:/drive.md', 'a\\b.md', '.git/test.md', 'contextspace-board.json', 'AGENTS.md', 'report.pdf']) {
      await expect(saveDocumentDraft(root, { ...sample, name })).rejects.toThrow('canonical relative path');
      await expect(deleteDocumentDraft(root, name)).rejects.toThrow('canonical relative path');
    }
    await expect(saveDocumentDraft(root, { ...sample, draft: '🙂'.repeat(DOCUMENT_DRAFT_LIMIT / 4) })).rejects.toThrow('2 MiB');
    expect(await listDocumentDrafts(root)).toEqual({ drafts: [], retiredRevisions: {} });
  });

  it('skips malformed entries and keeps valid drafts readable', async () => {
    await saveDocumentDraft(root, sample);
    const store = path.join(brandHome, 'document-drafts');
    const [folder] = await fs.readdir(store);
    await fs.writeFile(path.join(store, folder!, `${'a'.repeat(64)}.json`), '{ incomplete');
    expect((await listDocumentDrafts(root)).drafts).toHaveLength(1);
    expect(await saveDocumentDraft(root, { ...sample, name: 'another.md' })).toMatchObject({ draftRevision: 1 });
  });

  it('refuses a brand home inside the workspace before writing any file', async () => {
    vi.stubEnv('CONTEXTSPACE_HOME', path.join(root, 'brand'));
    await expect(saveDocumentDraft(root, sample)).rejects.toThrow('outside the workspace');
    expect(await fs.readdir(root)).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('accepts a workspace alias but refuses linked document paths', async () => {
    const alias = path.join(temp, 'alias');
    await fs.symlink(root, alias);
    await saveDocumentDraft(root, sample);
    expect((await listDocumentDrafts(alias)).drafts[0]?.draft).toBe(sample.draft);
    await fs.symlink(temp, path.join(root, 'nested'));
    expect((await listDocumentDrafts(root)).drafts).toEqual([]);
    await expect(saveDocumentDraft(root, sample)).rejects.toThrow('linked path components');
  });
});
