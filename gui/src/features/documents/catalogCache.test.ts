import { describe, expect, it } from 'vitest';
import { withCatalogFolder, withCatalogItem } from './catalogCache.js';
import { cleanDocumentCatalog, type DocumentCatalog } from './documentsCatalog.js';

const catalog: DocumentCatalog = cleanDocumentCatalog({
  items: [
    { path: 'notes/a.md', kind: 'markdown', size: 1, modifiedAt: '2026-01-01T00:00:00Z', title: 'A', excerpt: 'first', author: 'Ann', editable: true },
    { path: 'plan.md', kind: 'markdown', size: 2, modifiedAt: '2026-01-02T00:00:00Z', title: 'Plan', editable: false, readOnlyReason: 'Kept by ContextSpace' },
  ],
  folders: [{ path: 'notes', name: 'notes', parent: '', docCount: 1 }],
  recent: ['notes/a.md', 'plan.md'],
});
const entry = { kind: 'markdown' as const, size: 9, modifiedAt: '2026-02-01T00:00:00Z' };

describe('withCatalogItem', () => {
  it('adds a new document with the folders it lies in', () => {
    const next = withCatalogItem(catalog, { ...entry, path: '/notes/deep/er/b.md' });
    expect(next.items.at(-1)).toMatchObject({ path: 'notes/deep/er/b.md', name: 'b.md', folder: 'notes/deep/er', evidence: false, editable: true });
    expect(next.folders.map((folder) => [folder.path, folder.parent])).toEqual([
      ['notes', ''], ['notes/deep', 'notes'], ['notes/deep/er', 'notes/deep'],
    ]);
    expect(catalog.items).toHaveLength(2);
  });

  it('keeps what the entry does not say about a known document', () => {
    const next = withCatalogItem(catalog, { ...entry, path: 'plan.md' });
    expect(next.items).toHaveLength(2);
    expect(next.items[1]).toMatchObject({ title: 'Plan', size: 9, editable: false, readOnlyReason: 'Kept by ContextSpace' });
  });

  it('forgets an author only when the answer is the last word on it', () => {
    expect(withCatalogItem(catalog, { ...entry, path: 'notes/a.md' }).items[0]!.author).toBe('Ann');
    expect(withCatalogItem(catalog, { ...entry, path: 'notes/a.md', authorResolved: true }).items[0]).not.toHaveProperty('author');
  });

  it('puts a moved document in the place of the old one', () => {
    const next = withCatalogItem(catalog, { ...entry, path: 'b.md', title: 'A' }, 'notes/a.md');
    expect(next.items.map((item) => item.path)).toEqual(['plan.md', 'b.md']);
    expect(next.recent).toEqual(['b.md', 'plan.md']);
  });
});

it('adds a new folder once, with the ones above it', () => {
  const next = withCatalogFolder(withCatalogFolder(catalog, 'x/y'), 'x/y/');
  expect(next.folders.map((folder) => folder.path)).toEqual(['notes', 'x', 'x/y']);
  expect(withCatalogFolder(catalog, ' / ')).toBe(catalog);
});
