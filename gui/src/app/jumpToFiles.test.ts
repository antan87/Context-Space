import { describe, expect, it } from 'vitest';
import { cleanDocumentCatalog } from '../features/documents/documentsCatalog.js';
import { jumpFileResults } from './jumpToFiles.js';

const workspacePath = '/workspaces/release';
const path = 'ledger-sdk/docs/MIGRATION.md';
const catalog = cleanDocumentCatalog({ items: [
  { path: 'mentioned.md', title: path },
  { path, title: 'Workspace guide', evidence: true },
] });
const repo = {
  ...catalog.items[1]!,
  path: 'docs/MIGRATION.md',
  repo: 'ledger-sdk',
  repoPath: `${workspacePath}/ledger-sdk`,
};

describe('Jump to file results', () => {
  it('puts a resolver-confirmed repository match first and preserves a colliding workspace path', () => {
    const results = jumpFileResults(catalog, [{ ...repo, exact: true }], path, workspacePath);
    expect(results.flatMap(({ files }) => files.map(item => item.path))).toEqual([repo.path, path, 'mentioned.md']);
  });

  it('ranks an absolute workspace path above title hits and accepts Windows separators', () => {
    const absolute = `${workspacePath}/${path}`.replace(/\//g, '\\');
    expect(jumpFileResults(catalog, [], absolute, workspacePath)[0]?.files[0]?.path).toBe(path);
  });

  it('includes all matches and keeps a repository exact match first', () => {
    const many = cleanDocumentCatalog({
      items: Array.from({ length: 10 }, (_, index) => ({ path: `guide-${index}.md`, title: 'Guide' })),
    });
    const results = jumpFileResults(many, [{ ...repo, exact: true }], 'guide', workspacePath).flatMap(({ files }) => files);
    expect(results.map(item => item.path)).toEqual([repo.path, ...many.items.map(item => item.path)]);
    expect(results[0]).toMatchObject({ repo: 'ledger-sdk' });
    expect(jumpFileResults(many, [repo], ' ', workspacePath)).toEqual([]);
  });
});
