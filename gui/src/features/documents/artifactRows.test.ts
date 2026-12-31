import { describe, expect, it } from 'vitest';
import type { ArtifactRow } from './artifactGroups.js';
import { filterFolders, filterGroups, recoveredDrafts } from './artifactRows.js';
import { cleanDocumentCatalog, type DocumentCatalogItem } from './documentsCatalog.js';

const row = (path: string, repo?: string): ArtifactRow => ({
  ...cleanDocumentCatalog({ items: [{ path, kind: 'markdown', modifiedAt: '' }] }).items[0]!, ...(repo ? { repo } : {}),
});
const paths = (rows: readonly { path: string }[]) => rows.map((item) => item.path);

describe('filterGroups', () => {
  const groups = {
    written: [row('a.md'), row('notes/b.md'), row('notes/deep/c.md'), row('notes-old/d.md')],
    recent: [row('README.md', 'app'), row('README.md', 'site')],
    ai: [row('AGENTS.md'), row('notes/CLAUDE.md'), row('notes/AGENTS.md', 'app')],
  };

  it('shows a folder with what lies deeper in it, and nothing from the repositories', () => {
    const shown = filterGroups(groups, { folder: 'notes', isSearching: false });
    expect(paths(shown.written)).toEqual(['notes/b.md', 'notes/deep/c.md']);
    expect(shown.recent).toEqual([]);
    expect(paths(shown.ai)).toEqual(['notes/CLAUDE.md']);
  });

  it('shows one repository alone', () => {
    const shown = filterGroups(groups, { folder: '', repoFilter: 'app', isSearching: false });
    expect(shown.written).toEqual([]);
    expect(shown.recent.map((item) => item.repo)).toEqual(['app']);
    expect(shown.ai.map((item) => item.repo)).toEqual(['app']);
  });

  it('searches everywhere, whatever was chosen before', () => {
    expect(filterGroups(groups, { folder: 'notes', repoFilter: 'app', isSearching: true })).toEqual(groups);
  });
});

it('offers no folder that only holds evidence or files for the AI', () => {
  const { folders, ...rest } = cleanDocumentCatalog({
    folders: [{ path: 'notes' }, { path: 'evidence', evidence: true }, { path: '.claude' }, { path: 'a' }],
  });
  expect(paths(filterFolders({ ...rest, folders }, [], false))).toEqual(['a', 'notes']);
  expect(paths(filterFolders({ ...rest, folders }, [], true))).toEqual(['a', 'evidence', 'notes']);
});

describe('recoveredDrafts', () => {
  const draft = { editing: true, dirty: true, recovered: true, draft: 'x', baseContent: '' };
  const known = new Map<string, DocumentCatalogItem>([['a.md', row('a.md')], ['hidden/b.md', row('hidden/b.md')]]);
  const base = { drafts: { 'a.md': draft, 'hidden/b.md': draft, 'gone/c.md': draft }, itemByPath: known, shown: [row('a.md')], folder: '', query: '' };

  it('lists the ones no card on screen stands for, also when the file is gone', () => {
    expect(recoveredDrafts(base).map((item) => [item.path, item.folder])).toEqual([['hidden/b.md', 'hidden'], ['gone/c.md', 'gone']]);
  });

  it('does not take a repository document at the same path for the card', () => {
    expect(paths(recoveredDrafts({ ...base, shown: [row('a.md', 'app')] }))).toContain('a.md');
  });

  it('follows the search, and leaves out text that is saved or typed just now', () => {
    expect(paths(recoveredDrafts({ ...base, query: ' GONE ' }))).toEqual(['gone/c.md']);
    expect(recoveredDrafts({ ...base, drafts: { 'gone/c.md': { ...draft, dirty: false }, 'gone/d.md': { ...draft, recovered: false } } })).toEqual([]);
  });
});

it('offers the folder of an app, but not the ones inside it until its parts are asked for', () => {
  const catalog = cleanDocumentCatalog({
    items: [
      { path: 'app/README.md', kind: 'markdown', modifiedAt: '' },
      { path: 'app/src/logo.svg', kind: 'image', modifiedAt: '', partOf: 'app' },
      { path: 'shots/a.png', kind: 'image', modifiedAt: '', partOf: 'shots' },
    ],
    folders: ['app', 'app/src', 'shots', 'new'].map((path) => ({ path, name: path })),
  });
  expect(paths(filterFolders(catalog, [], false))).toEqual(['app', 'new', 'shots']);
  expect(paths(filterFolders(catalog, [], false, true))).toEqual(['app', 'app/src', 'new', 'shots']);
});
