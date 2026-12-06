import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, FileImage, FileText, Folder, List, PanelLeftClose } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, IconButton, Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from '../../design/index.js';
import { handleArtifactListKeys, isSkillCopy } from './artifactFiles.js';
import { artifactAuthorLabel } from './artifactAuthor.js';
import { AI_ARTIFACTS, REPO_ARTIFACTS, REPO_ARTIFACTS_HINT, WRITTEN_ARTIFACTS, type ArtifactRow } from './artifactGroups.js';
import { cn } from '../../lib/utils.js';
import type { DocumentCatalogFolder } from './documentsCatalog.js';
import { documentRowKey, sameDocument, type DocumentLocation, type RepositorySearchStatus } from './repositoryDocuments.js';

export interface DocumentsNavigation {
  openDocument: DocumentLocation | null;
  folders: readonly DocumentCatalogFolder[];
  folderCounts: ReadonlyMap<string, number>;
  written: readonly ArtifactRow[];
  recent: readonly ArtifactRow[];
  ai: readonly ArtifactRow[];
  skillResults: readonly ArtifactRow[];
  aiExpanded?: boolean;
  searchStatus?: RepositorySearchStatus;
  searchTruncated?: boolean;
  onBack: () => void;
  onFile: (file: ArtifactRow, opener: HTMLElement) => void;
  skillsHref: string;
}

const rowClass = 'h-auto min-h-7 w-full justify-start gap-1.5 whitespace-normal px-2 py-1 text-left';
const headingType = 'text-xs font-semibold';
const headingClass = `px-2 pt-2 pb-1 ${headingType}`;

export function AiArtifactGroup({ expanded, count, onToggle, className, compact, children }: {
  expanded: boolean;
  count: number;
  onToggle: () => void;
  className?: string;
  compact?: boolean;
  children: ReactNode;
}) {
  const id = useId();
  return <section className={className}>
    <h3 className={compact ? headingType : 'text-sm font-semibold'}>
      <button
        type="button" data-artifact-fold=""
        className="flex min-h-7 items-start gap-1.5 rounded-sm py-1 text-left focus-visible:outline-2 focus-visible:outline-ring"
        aria-expanded={expanded} aria-controls={id} onClick={onToggle}
      >
        <ChevronDown aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0 text-muted-foreground', !expanded && '-rotate-90')} />
        <span><span>{AI_ARTIFACTS}</span> <span className="font-normal text-muted-foreground">{count} · what the AI reads to stay on track</span></span>
      </button>
    </h3>
    <div id={id} hidden={!expanded}>{expanded && children}</div>
  </section>;
}

export function ArtifactSkillsLink({ href }: { href: string }) {
  return <p className="py-2 text-xs text-muted-foreground">Skills the AI follows are under <Link className="text-primary underline underline-offset-2" to={href}>Skills →</Link></p>;
}

function FolderRows({ path, name, count, collapsed, onToggle, children }: {
  path: string; name: string; count: number; collapsed: boolean; onToggle: (path: string) => void; children: ReactNode;
}) {
  const id = useId();
  return <li>
    <Button size="sm" variant="ghost" data-artifact-fold="" aria-expanded={!collapsed} aria-controls={id} className={rowClass} onClick={() => onToggle(path)}>
      <ChevronDown aria-hidden="true" className={cn('size-3 shrink-0', collapsed && '-rotate-90')} />
      <Folder aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 truncate">{name}</span> <span className="text-muted-foreground">{count}</span>
    </Button>
    <ul className="pl-3" id={id} hidden={collapsed}>{children}</ul>
  </li>;
}

function groupBy<T>(items: readonly T[], keyOf: (item: T) => string) {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  return groups;
}

function NavigationRows({ openDocument, folders, folderCounts, written, recent, ai, skillResults, aiExpanded, searchStatus, searchTruncated, onFile, skillsHref }: Omit<DocumentsNavigation, 'onBack'>) {
  const activeAi = [...ai, ...skillResults].find(file => sameDocument(file, openDocument));
  const autoOpen = activeAi ? documentRowKey(activeAi) : aiExpanded ? 'search' : undefined;
  const [previousAutoOpen, setPreviousAutoOpen] = useState<string>();
  const [expanded, setExpanded] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  if (previousAutoOpen !== autoOpen) {
    setPreviousAutoOpen(autoOpen);
    if (autoOpen) setExpanded(true);
  }
  const toggle = (path: string) => setCollapsed(previous => {
    const next = new Set(previous);
    if (!next.delete(path)) next.add(path);
    return next;
  });
  const renderFile = (file: ArtifactRow) => {
    const active = sameDocument(file, openDocument);
    const Icon = file.kind === 'image' ? FileImage : FileText;
    return (
      <li key={documentRowKey(file)}>
        <Button size="sm" variant="ghost" aria-current={active ? 'page' : undefined}
          data-doc-nav-path={file.path} data-doc-repo={file.repo}
          title={[artifactAuthorLabel(file.author), file.repo ? `${file.repo} · ${file.path}` : file.path].filter(Boolean).join(' · ')}
          className={cn(rowClass, active && 'border-l-primary bg-primary/10 font-semibold text-foreground')}
          onClick={event => onFile(file, event.currentTarget)}
        >
          <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 truncate">{file.title}</span>
          {isSkillCopy(file.path) && <span className="ml-auto shrink-0 text-xs text-muted-foreground">Skill</span>}
        </Button>
      </li>
    );
  };

  const foldersByParent = groupBy(folders, folder => folder.parent);
  const writtenByFolder = groupBy(written, file => file.folder);
  const recentByRepo = groupBy(recent, file => file.repo ?? '');
  const renderFolder = (folder: DocumentCatalogFolder): ReactNode => (
    <FolderRows key={folder.path} path={folder.path} name={folder.name}
      count={folderCounts.get(folder.path) ?? 0}
      collapsed={collapsed.has(folder.path)} onToggle={toggle}>
      {writtenByFolder.get(folder.path)?.map(renderFile)}
      {foldersByParent.get(folder.path)?.map(renderFolder)}
    </FolderRows>
  );

  return (
    <div onKeyDown={handleArtifactListKeys} className="space-y-2">
      {searchStatus && <p className="px-2 pt-1 text-xs text-muted-foreground">Search results</p>}
      <section>
        <h3 className={headingClass}>{WRITTEN_ARTIFACTS} <span className="font-normal text-muted-foreground">{written.length}</span></h3>
        <ul>
          {written.filter(file => !file.folder || !folders.some(folder => folder.path === file.folder)).map(renderFile)}
          {foldersByParent.get('')?.map(renderFolder)}
        </ul>
      </section>
      <section>
        <h3 className={headingClass}>{REPO_ARTIFACTS} <span className="font-normal text-muted-foreground">{recent.length} · {REPO_ARTIFACTS_HINT}</span></h3>
        <ul>{[...recentByRepo].map(([repo, files]) => (
          <FolderRows key={repo} path={`repo:${repo}`} name={repo} count={files.length} collapsed={collapsed.has(`repo:${repo}`)} onToggle={toggle}>
            {files.map(renderFile)}
          </FolderRows>
        ))}</ul>
      </section>
      <AiArtifactGroup expanded={expanded} count={ai.length} onToggle={() => setExpanded(!expanded)} className="px-2" compact>
        <ul>{[...ai, ...skillResults].map(renderFile)}</ul>
        <ArtifactSkillsLink href={skillsHref} />
      </AiArtifactGroup>
      {searchStatus === 'complete' && !written.length && !recent.length && !ai.length && !skillResults.length && (
        <p className="px-2 py-1 text-xs text-muted-foreground">No matching artifacts</p>
      )}
      {searchStatus === 'searching' && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">Searching repositories…</p>}
      {searchStatus === 'incomplete' && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">Repository search is incomplete.</p>}
      {searchTruncated && <p className="px-2 py-1 text-xs text-muted-foreground">More repository results match. Refine your search to see them.</p>}
    </div>
  );
}

export function DocumentsNavRail({ onBack, onHide, reading, ...rows }: DocumentsNavigation & { reading: boolean; onHide: () => void }) {
  return (
    <nav aria-label="Artifact navigation" data-documents-nav-rail=""
      className="hidden min-h-0 w-64 shrink-0 flex-col border-r border-border bg-background @[46rem]:flex">
      <div className="flex items-center justify-between gap-1 p-2">
        <Button size="sm" variant="ghost" aria-label={reading ? 'Close document' : undefined} className="min-w-0 justify-start gap-1 px-2" onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="shrink-0" />
          All artifacts
        </Button>
        <IconButton size="sm" label="Hide artifact navigation" icon={<PanelLeftClose />} onClick={onHide} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2 pt-0"><NavigationRows {...rows} /></div>
    </nav>
  );
}

export function DocumentsNavPopup({ railVisible, onShowRail, onFile, onBack, ...navigation }: DocumentsNavigation & {
  railVisible: boolean;
  onShowRail: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choseDestination = useRef(false);
  return (
    <>
      {!railVisible && (
        <IconButton size="xs" className="hidden @[46rem]:inline-flex" label="Show artifact navigation" icon={<List />} onClick={onShowRail} />
      )}
      <span className="inline-flex shrink-0 @[46rem]:hidden">
        <Popover open={open} onOpenChange={next => {
          if (next) choseDestination.current = false;
          setOpen(next);
        }}>
          <PopoverTrigger render={<IconButton size="xs" label="Browse artifacts" icon={<List />} />} />
          <PopoverPopup align="start" finalFocus={() => !choseDestination.current} className="w-64 max-w-[calc(100vw-2rem)]" viewportClassName="px-2 py-2">
            <PopoverTitle className="sr-only">Artifact navigation</PopoverTitle>
            <Button size="sm" variant="ghost" onClick={() => { setOpen(false); onBack(); }}><ArrowLeft aria-hidden="true" />All artifacts</Button>
            <NavigationRows {...navigation} onFile={(file, opener) => {
              if (sameDocument(file, navigation.openDocument)) return;
              choseDestination.current = true;
              setOpen(false);
              onFile(file, opener);
            }} />
          </PopoverPopup>
        </Popover>
      </span>
    </>
  );
}
