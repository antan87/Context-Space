import type { DocumentCatalogItem } from './documentsCatalog.js';

export interface DocumentLocation {
  path: string;
  repo?: string;
}

export type DocumentRow = DocumentCatalogItem & { repo?: string; exact?: boolean };
export type RepositoryDocumentRow = DocumentRow & { repo: string };

export interface RepositorySearchResult {
  items: RepositoryDocumentRow[];
  truncated?: boolean;
  incomplete?: boolean;
}

export function sameDocument(left: DocumentLocation, right: DocumentLocation | null) {
  return left.path === right?.path && left.repo === right.repo;
}

export function documentRowKey({ repo, path }: DocumentLocation) {
  return JSON.stringify([repo ?? null, path]);
}

export type RepositorySearchStatus = 'searching' | 'incomplete' | 'complete';

export function repositorySearchState(currentQuery: boolean, failed: boolean, result?: RepositorySearchResult): RepositorySearchStatus {
  if (!currentQuery) return 'searching';
  if (failed || result?.incomplete) return 'incomplete';
  return result ? 'complete' : 'searching';
}
