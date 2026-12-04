import { describe, expect, it } from 'vitest';
import { documentRowKey, repositorySearchState, sameDocument } from './repositoryDocuments.js';

describe('repository documents in the reader', () => {
  it('distinguishes workspace and repository paths and files with the same path in different repos', () => {
    const repo = { repo: 'ledger-sdk', path: 'docs/MIGRATION.md' };
    const workspace = { path: 'ledger-sdk/docs/MIGRATION.md' };
    const sameName = { path: repo.path };
    expect(new Set([repo, workspace, sameName, { ...repo, repo: 'ledger-app' }].map(documentRowKey)).size).toBe(4);
    expect(sameDocument(repo, sameName)).toBe(false);
    expect(sameDocument(repo, { ...repo, repo: 'ledger-app' })).toBe(false);
    expect(sameDocument(repo, { ...repo })).toBe(true);
    expect(sameDocument(workspace, null)).toBe(false);
  });

  it('only considers an empty response conclusive after the current query settles successfully', () => {
    expect(repositorySearchState(false, false, { items: [] })).toBe('searching');
    expect(repositorySearchState(true, false)).toBe('searching');
    expect(repositorySearchState(true, true)).toBe('incomplete');
    expect(repositorySearchState(true, false, { items: [], incomplete: true })).toBe('incomplete');
    expect(repositorySearchState(true, false, { items: [] })).toBe('complete');
  });
});
