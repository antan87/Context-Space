import { AI_ARTIFACTS, REPO_ARTIFACTS, WRITTEN_ARTIFACTS, searchArtifactGroups, type ArtifactRow } from '../features/documents/artifactGroups.js';
import type { DocumentCatalog } from '../features/documents/documentsCatalog.js';
import type { RepositoryDocumentRow } from '../features/documents/repositoryDocuments.js';

export function jumpFileResults(
  catalog: DocumentCatalog | undefined,
  repository: readonly RepositoryDocumentRow[],
  term: string,
  workspacePath: string,
  workspaceNames: readonly (string | undefined)[] = [],
): { title: string; files: (ArtifactRow & { exactPath: boolean })[] }[] {
  if (!term.trim()) return [];
  const path = term.trim().replace(/\\/g, '/');
  const root = workspacePath.replace(/\\/g, '/').replace(/\/+$/, '');
  const relative = path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path.replace(/^\.\//, '');
  const includeEvidence = catalog?.items.some(item => item.evidence && item.path === relative);
  const { written, recent, ai, skillResults } = searchArtifactGroups(catalog, repository, workspaceNames, relative, includeEvidence);
  const isExactPath = (item: ArtifactRow) => Boolean(item.exact || (!item.repo && item.path === relative));
  const rankExact = (item: ArtifactRow) => Number(isExactPath(item));
  const sections: { title: string; files: ArtifactRow[] }[] = [
    { title: WRITTEN_ARTIFACTS, files: written.sort((a, b) => rankExact(b) - rankExact(a)) },
    { title: REPO_ARTIFACTS, files: recent.sort((a, b) => rankExact(b) - rankExact(a)) },
    { title: AI_ARTIFACTS, files: [...ai, ...skillResults] },
  ].filter(({ files }) => files.length > 0);
  // Keep a resolver-confirmed repository path ahead of any colliding workspace result.
  return sections
    .sort((a, b) => Number(b.files.some(file => file.exact)) - Number(a.files.some(file => file.exact)))
    .map(({ title, files }) => ({ title, files: files.map(file => ({ ...file, exactPath: isExactPath(file) })) }));
}
