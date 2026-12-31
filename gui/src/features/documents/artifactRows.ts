import { isAiArtifact, isSkillCopy } from './artifactFiles.js';
import type { groupArtifacts, ArtifactRow, searchArtifactGroups } from './artifactGroups.js';
import type { ReaderDocumentDraftState } from './documentMutations.js';
import { inferKindFromPath, type DocumentCatalog, type DocumentCatalogFolder, type DocumentCatalogItem } from './documentsCatalog.js';

export type ArtifactGroups = ReturnType<typeof groupArtifacts> | ReturnType<typeof searchArtifactGroups>;

const inFolder = (item: ArtifactRow, folder: string) => item.folder === folder || item.folder.startsWith(`${folder}/`);

/**
 * The folders to filter by. A folder that only holds files for the AI is not one of them, and neither is one inside an
 * app: the app's own folder leads there.
 */
export function filterFolders(catalog: DocumentCatalog | undefined, written: readonly ArtifactRow[], showEvidence: boolean, showParts = false): DocumentCatalogFolder[] {
  const onlyParts = (folder: string) => {
    const held = (catalog?.items ?? []).filter((item) => !item.evidence && inFolder(item, folder));
    return held.length > 0 && held.every((item) => item.partOf && item.partOf !== folder);
  };
  return (catalog?.folders ?? []).filter((entry) =>
    !isSkillCopy(entry.path) && (showEvidence || !entry.evidence) && (showParts || !onlyParts(entry.path))
    && (!isAiArtifact(`${entry.path}/file.md`) || written.some((item) => inFolder(item, entry.path))),
  ).sort((a, b) => a.path.localeCompare(b.path));
}

/** The rows of each group for the chosen folder or repository. A search looks through all of them. */
export function filterGroups(groups: Pick<ArtifactGroups, 'written' | 'recent' | 'ai'>, { folder, repoFilter, isSearching }: {
  folder: string;
  repoFilter?: string;
  isSearching: boolean;
}): { written: ArtifactRow[]; recent: ArtifactRow[]; ai: ArtifactRow[] } {
  const { written, recent, ai } = groups;
  if (isSearching) return { written, recent, ai };
  return {
    written: repoFilter ? [] : written.filter((item) => !folder || inFolder(item, folder)),
    recent: folder ? [] : recent.filter((item) => !repoFilter || item.repo === repoFilter),
    ai: folder ? ai.filter((item) => !item.repo && inFolder(item, folder))
      : repoFilter ? ai.filter((item) => item.repo === repoFilter) : ai,
  };
}

/** Unsaved text kept from an earlier visit whose document is not among the rows on screen. */
export function recoveredDrafts({ drafts, itemByPath, shown, folder, query }: {
  drafts: Record<string, ReaderDocumentDraftState>;
  itemByPath: ReadonlyMap<string, DocumentCatalogItem>;
  shown: readonly ArtifactRow[];
  folder: string;
  query: string;
}): DocumentCatalogItem[] {
  const term = query.trim().toLowerCase();
  return Object.entries(drafts).flatMap(([path, draft]): DocumentCatalogItem[] => {
    if (!draft.dirty || !draft.recovered || isSkillCopy(path)) return [];
    const item = itemByPath.get(path);
    if (item && shown.some((row) => !row.repo && row.path === path)) return [];
    if (term && !path.toLowerCase().includes(term)) return [];
    if (item) return folder === '' ? [item] : [];
    const name = path.split('/').at(-1)!;
    return [{
      path, name, folder: path.slice(0, -name.length).replace(/\/$/, ''),
      title: name, kind: inferKindFromPath(path), size: 0, modifiedAt: draft.updatedAt ?? '',
      excerpt: '', evidence: false, editable: true,
    }];
  });
}
