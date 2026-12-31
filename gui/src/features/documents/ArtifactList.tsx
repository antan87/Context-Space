import type { RefObject } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { Folder } from 'lucide-react';
import { Button, chipClass, Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle, Spinner } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { ArtifactCard } from './ArtifactCard.js';
import { handleArtifactListKeys } from './artifactFiles.js';
import { REPO_ARTIFACTS, REPO_ARTIFACTS_HINT, WRITTEN_ARTIFACTS, type ArtifactRow } from './artifactGroups.js';
import { AiArtifactGroup, ArtifactSkillsLink } from './DocumentsNavRail.js';
import type { DocumentCatalog, DocumentCatalogFolder, DocumentCatalogItem } from './documentsCatalog.js';
import { documentRowKey, type RepositorySearchStatus } from './repositoryDocuments.js';
import type { ArtifactFilter } from './useArtifactFilter.js';

/** Every artifact as a card: what was written for this work, documents in its repositories, and files for the AI. */
export function ArtifactList({
  workspaceId, listRef, crumbsRef, catalogQuery, filter, folders, folderCounts, repoCounts, written, recent, ai, skillResults, found, evidenceCount, parts,
  aiExpanded, drafts, hasUnsavedDraft, dragging, now, skillsHref, repoRecentIncomplete, repoSearchStatus, repoSearchTruncated,
  onOpen, onShowAll, onFolder, onRepo, onClearSearch,
}: {
  workspaceId?: string;
  listRef: RefObject<HTMLElement | null>;
  crumbsRef: RefObject<HTMLElement | null>;
  catalogQuery: UseQueryResult<DocumentCatalog, Error>;
  filter: Pick<ArtifactFilter, 'folder' | 'repoFilter' | 'isSearching' | 'showEvidence' | 'setShowEvidence' | 'showParts' | 'setShowParts' | 'setShowAi'>;
  folders: readonly DocumentCatalogFolder[];
  folderCounts: ReadonlyMap<string, number>;
  repoCounts: ReadonlyMap<string, number>;
  written: readonly ArtifactRow[];
  recent: readonly ArtifactRow[];
  ai: readonly ArtifactRow[];
  skillResults: readonly ArtifactRow[];
  /** How many artifacts a search found, also those in a closed group. */
  found: number;
  evidenceCount: number;
  /** How many files are only a part of each document or folder. */
  parts: ReadonlyMap<string, number>;
  aiExpanded: boolean;
  drafts: readonly DocumentCatalogItem[];
  hasUnsavedDraft: (path: string) => boolean;
  dragging: boolean;
  now: Date;
  skillsHref: string;
  repoRecentIncomplete?: boolean;
  repoSearchStatus: RepositorySearchStatus;
  repoSearchTruncated?: boolean;
  onOpen: (item: ArtifactRow, card: HTMLElement) => void;
  onShowAll: () => void;
  onFolder: (path: string) => void;
  onRepo: (repo: string) => void;
  onClearSearch: () => void;
}) {
  const { folder, repoFilter, isSearching, showEvidence, setShowEvidence, showParts, setShowParts, setShowAi } = filter;
  const partCount = [...parts.values()].reduce((sum, count) => sum + count, 0);
  const catalog = catalogQuery.data;
  const card = (item: ArtifactRow, section: string) => (
    <ArtifactCard key={documentRowKey(item)} item={item} section={section} now={now} workspaceId={workspaceId} onOpen={onOpen} parts={item.repo ? 0 : parts.get(item.path)}
      unsaved={section === 'drafts' || (!item.repo && hasUnsavedDraft(item.path))} />
  );
  return (
    <section
      ref={listRef}
      aria-label="Artifacts list"
      tabIndex={-1}
      onKeyDown={handleArtifactListKeys}
      className="@container h-full min-w-0 flex-1 overflow-y-auto px-4 pb-10 pt-3 @[48rem]:px-6"
    >
      <div className="max-w-[52rem]">
      {dragging && (
        <div
          role="status"
          data-testid="documents-drop-zone"
          className="pointer-events-none sticky top-2 z-10 mb-4 rounded-card border-2 border-dashed border-primary bg-card/95 px-4 py-3 text-center text-xs font-medium leading-4 text-foreground shadow-sm"
        >
          Drop files to add to {folder ? `"${folder}"` : 'workspace root'}
        </div>
      )}

      {!catalog && catalogQuery.isPending && (
        <div role="status" className="flex h-48 items-center justify-center gap-2 text-sm text-muted-foreground">
          <Spinner aria-hidden="true" className="size-4" />
          <span>Loading artifacts</span>
        </div>
      )}

      {drafts.length > 0 && (
        <div className="mb-6 space-y-2">
          <h3 className="text-sm font-semibold">Recovered drafts</h3>
          <div className="grid grid-cols-1 gap-2.5 @[28rem]:grid-cols-2 @[52rem]:grid-cols-3">
            {drafts.map((item) => card(item, 'drafts'))}
          </div>
        </div>
      )}

      {!catalog && catalogQuery.isError && (
        <Empty>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Folder />
            </EmptyMedia>
            <EmptyTitle>Could not load artifacts</EmptyTitle>
            <EmptyDescription>
              {catalogQuery.error instanceof Error ? catalogQuery.error.message : 'Unable to read workspace artifacts.'}
            </EmptyDescription>
          </EmptyHeader>
          <Button variant="outline" size="sm" onClick={() => void catalogQuery.refetch()}>
            Retry
          </Button>
        </Empty>
      )}

      {catalog && <>
        <nav ref={crumbsRef} aria-label="Filter artifacts" className="mb-5 flex flex-wrap items-center gap-1.5">
          <button type="button" aria-pressed={!folder && !repoFilter && !isSearching} className={cn(chipClass({ selected: !folder && !repoFilter && !isSearching }), 'gap-1 rounded-full text-xs')} onClick={onShowAll}>All</button>
          {folders.filter(entry => !entry.evidence).map(entry => <button key={entry.path} type="button" title={entry.path}
            aria-pressed={!isSearching && folder === entry.path} className={cn(chipClass({ selected: !isSearching && folder === entry.path }), 'gap-1 rounded-full text-xs max-w-full truncate')}
            onClick={() => onFolder(entry.path)}>
            <span className="min-w-0 truncate">{entry.name}</span> <span className="text-muted-foreground">{folderCounts.get(entry.path) ?? 0}</span>
          </button>)}
          {[...repoCounts].map(([repo, count]) => <button key={repo} type="button"
            aria-pressed={!isSearching && repoFilter === repo} className={cn(chipClass({ selected: !isSearching && repoFilter === repo }), 'gap-1 rounded-full text-xs max-w-full truncate')}
            onClick={() => onRepo(repo)}>
            <span className="min-w-0 truncate">{repo}</span> <span className="text-muted-foreground">{count}</span>
          </button>)}
        </nav>
        {isSearching && <h3 className="mb-3 text-sm text-muted-foreground">Found {found}</h3>}
        {evidenceCount > 0 && <Button size="sm" variant="ghost" aria-pressed={showEvidence} className="mb-3"
          onClick={() => setShowEvidence(value => !value)}>{showEvidence ? 'Hide evidence' : 'Include evidence'}</Button>}
        {partCount > 0 && !isSearching && !folder && !repoFilter && <Button size="sm" variant="ghost" aria-pressed={showParts} className="mb-3"
          title="Pictures on a page, files of an app and series of pictures"
          onClick={() => setShowParts(value => !value)}>{showParts ? 'Hide parts of pages and apps' : `Show parts of pages and apps (${partCount})`}</Button>}
        <div className="space-y-5">
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{WRITTEN_ARTIFACTS} <span className="font-normal text-muted-foreground">{written.length}</span></h3>
            {written.map(item => card(item, isSearching ? 'search' : 'written'))}
          </section>
          <section className="space-y-2">
            <h3 className="text-sm font-semibold">{REPO_ARTIFACTS} <span className="font-normal text-muted-foreground">{recent.length} · {REPO_ARTIFACTS_HINT}</span></h3>
            {recent.map(item => card(item, 'repository'))}
            {!isSearching && repoRecentIncomplete && <p role="status" className="text-sm text-muted-foreground">Recent repository changes are incomplete.</p>}
            {isSearching && repoSearchStatus === 'searching' && <p role="status" className="text-sm text-muted-foreground">Searching repositories…</p>}
            {isSearching && repoSearchStatus === 'incomplete' && <p role="status" className="text-sm text-muted-foreground">Repository search is incomplete. Try a more specific path or search again.</p>}
            {isSearching && repoSearchTruncated && <p className="text-sm text-muted-foreground">More repository results match. Refine your search to see them.</p>}
          </section>
          <AiArtifactGroup expanded={aiExpanded} count={ai.length} onToggle={() => setShowAi(!aiExpanded)}>
            <div className="space-y-2 pt-2">{[...ai, ...skillResults].map(item => card(item, 'ai'))}</div>
            <ArtifactSkillsLink href={skillsHref} />
          </AiArtifactGroup>
          {!written.length && !recent.length && !ai.length && !skillResults.length && (!isSearching || repoSearchStatus === 'complete') && (
            <div className="space-y-2 text-sm text-muted-foreground">
              <p>{isSearching ? 'No matching artifacts' : 'No artifacts here'}</p>
              {isSearching && <p>Searched this workspace and its repositories.</p>}
              {isSearching && <Button size="sm" variant="outline" onClick={onClearSearch}>Clear search</Button>}
            </div>
          )}
        </div>
      </>}
      </div>
    </section>
  );
}
