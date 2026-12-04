import { searchCatalog, type DocumentCatalog, type DocumentCatalogItem } from '../features/documents/documentsCatalog.js';
import type { RepositoryDocumentRow } from '../features/documents/repositoryDocuments.js';

const FILE_LIMIT = 8;

/** Keep Documents' relevance order within each source, with pasted paths ahead of word matches. */
export function jumpFileResults(
  catalog: DocumentCatalog | undefined,
  repository: readonly RepositoryDocumentRow[],
  term: string,
  workspacePath: string,
): (DocumentCatalogItem | RepositoryDocumentRow)[] {
  if (!term.trim()) return [];
  const path = term.trim().replace(/\\/g, '/');
  const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\.\//, '');
  const workspace = catalog ? searchCatalog(catalog, relative, { includeEvidence: true }) : [];
  const workspacePathMatches = workspace.filter((item) => item.path === relative);
  const workspaceWordMatches = workspace.filter((item) => item.path !== relative);
  return [
    ...repository.filter((item) => item.exact),
    ...workspacePathMatches,
    ...workspaceWordMatches,
    ...repository.filter((item) => !item.exact),
  ].slice(0, FILE_LIMIT);
}
