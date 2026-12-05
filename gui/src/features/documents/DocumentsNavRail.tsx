import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronDown, FileImage, FileText, Folder, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Button, IconButton, Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from '../../design/index.js';
import { handleArtifactListKeys, isAiArtifact } from './artifactFiles.js';
import { cn } from '../../lib/utils.js';
import type { DocumentCatalogFolder } from './documentsCatalog.js';
import { documentRowKey, sameDocument, type DocumentLocation, type DocumentRow, type RepositorySearchStatus } from './repositoryDocuments.js';

export interface DocumentsNavigation {
  backLabel: string;
  folderLabel: string;
  openDocument: DocumentLocation | null;
  folders: DocumentCatalogFolder[];
  files: DocumentRow[];
  aiExpanded?: boolean;
  repositories: DocumentRow[];
  searchStatus?: RepositorySearchStatus;
  searchTruncated?: boolean;
  onBack: () => void;
  onFolder: (folder: string) => void;
  onFile: (file: DocumentRow, opener: HTMLElement) => void;
}

const rowClass = 'h-auto min-h-8 w-full justify-start gap-2 whitespace-normal px-2 py-1 text-left';

export function AiArtifactGroup({ expanded, onToggle, className, children }: {
  expanded: boolean;
  onToggle: () => void;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  return <section className={className}>
    <Button
      type="button" size="sm" variant="ghost" data-artifact-fold=""
      className="min-h-7 justify-start gap-1.5 px-2 text-sm"
      aria-expanded={expanded} aria-controls={id} onClick={onToggle}
    >
      <ChevronDown aria-hidden="true" className={cn('size-4', !expanded && '-rotate-90')} />
      For the AI
    </Button>
    <div id={id} hidden={!expanded}>{expanded && children}</div>
  </section>;
}

function NavigationRows({ openDocument, folders, files, repositories, aiExpanded, searchStatus, searchTruncated, onFolder, onFile }: Pick<
  DocumentsNavigation, 'openDocument' | 'folders' | 'files' | 'repositories' | 'aiExpanded' | 'searchStatus' | 'searchTruncated' | 'onFolder' | 'onFile'
>) {
  const aiFiles = [...files, ...repositories].filter(file => isAiArtifact(file.path, Boolean(file.repo)));
  const activeAi = aiFiles.some(file => sameDocument(file, openDocument));
  const [choice, setChoice] = useState<boolean>();
  const expanded = (choice ?? Boolean(aiExpanded)) || activeAi || Boolean(searchStatus && aiFiles.length);
  const renderFile = (file: DocumentRow) => {
    const active = sameDocument(file, openDocument);
    const Icon = file.kind === 'image' ? FileImage : FileText;
    const label = file.repo ? `${file.repo} · ${file.path}` : file.path;
    return (
      <li key={documentRowKey(file)}>
        <Button
          size="sm"
          variant="ghost"
          aria-current={active ? 'page' : undefined}
          data-doc-nav-path={file.path}
          data-doc-repo={file.repo}
          title={file.title}
          className={cn(rowClass, active && 'border-primary/50 bg-accent text-accent-foreground')}
          onClick={event => onFile(file, event.currentTarget)}
        >
          <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0">
            <span className="block truncate">{file.title}</span>
            <span title={label} className="block truncate text-xs font-normal text-muted-foreground">{label}</span>
            {file.exact && <span className="block text-xs text-muted-foreground">Exact match</span>}
          </span>
        </Button>
      </li>
    );
  };

  return (
    <div onKeyDown={handleArtifactListKeys}>
      <ul className="space-y-0.5">
        {folders.map(folder => (
          <li key={folder.path}>
            <Button size="sm" variant="ghost" className={rowClass} onClick={() => onFolder(folder.path)}>
              <Folder aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 break-words">{folder.name}</span>
            </Button>
          </li>
        ))}
        {files.filter(file => !isAiArtifact(file.path)).map(renderFile)}
      </ul>
      {repositories.some(file => !isAiArtifact(file.path, true)) && (
        <>
          <p className="px-2 pt-2 text-xs font-medium text-muted-foreground">In your repositories</p>
          <ul className="space-y-0.5">{repositories.filter(file => !isAiArtifact(file.path, true)).map(renderFile)}</ul>
        </>
      )}
      {aiFiles.length > 0 && (
        <AiArtifactGroup expanded={expanded} onToggle={() => setChoice(!expanded)}>
          <ul className="space-y-0.5">{aiFiles.map(renderFile)}</ul>
        </AiArtifactGroup>
      )}
      {searchStatus === 'complete' && files.length === 0 && repositories.length === 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">
          <span className="block">No matching artifacts</span>
          Searched this workspace and its repositories.
        </p>
      )}
      {searchStatus === 'searching' && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">Searching repositories…</p>}
      {searchStatus === 'incomplete' && <p role="status" className="px-2 py-1 text-xs text-muted-foreground">Repository search is incomplete.</p>}
      {searchTruncated && <p className="px-2 py-1 text-xs text-muted-foreground">More repository results match. Refine your search to see them.</p>}
    </div>
  );
}

export function DocumentsNavRail({ backLabel, folderLabel, onBack, onHide, ...rows }: DocumentsNavigation & { onHide: () => void }) {
  return (
    <nav
      aria-label="Artifact navigation"
      data-documents-nav-rail=""
      className="hidden min-h-0 w-64 shrink-0 flex-col border-r border-border bg-card/60 @[56rem]:flex"
    >
      <div className="flex items-center justify-between gap-1 border-b border-border p-2">
        <Button size="sm" variant="ghost" aria-label="Close document" title={backLabel} className="min-w-0 justify-start gap-1 px-2" onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="shrink-0" />
          <span className="truncate">{backLabel}</span>
        </Button>
        <IconButton size="sm" label="Hide artifact navigation" icon={<PanelLeftClose />} onClick={onHide} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <p title={folderLabel} className="truncate px-2 py-1 text-xs font-medium text-muted-foreground">{folderLabel}</p>
        <NavigationRows {...rows} />
      </div>
    </nav>
  );
}

export function DocumentsNavPopup({ railVisible, onShowRail, folderLabel, onFile, onFolder, ...navigation }: DocumentsNavigation & {
  railVisible: boolean;
  onShowRail: () => void;
}) {
  const [open, setOpen] = useState(false);
  const choseDestination = useRef(false);
  return (
    <>
      {!railVisible && (
        <IconButton size="xs" className="hidden @[56rem]:inline-flex" label="Show artifact navigation" icon={<PanelLeftOpen />} onClick={onShowRail} />
      )}
      <span className="inline-flex shrink-0 @[56rem]:hidden">
        <Popover open={open} onOpenChange={(next) => {
          if (next) choseDestination.current = false;
          setOpen(next);
        }}>
          <PopoverTrigger
            render={<IconButton size="xs" label="Browse artifacts in folder" icon={<PanelLeftOpen />} />}
          />
          <PopoverPopup align="start" finalFocus={() => !choseDestination.current} className="w-64 max-w-[calc(100vw-2rem)]" viewportClassName="px-2 py-2">
            <PopoverTitle className="truncate px-2 py-1 text-xs text-muted-foreground">{folderLabel}</PopoverTitle>
            <NavigationRows
              {...navigation}
              onFile={(file, opener) => {
                if (sameDocument(file, navigation.openDocument)) return;
                choseDestination.current = true;
                setOpen(false);
                onFile(file, opener);
              }}
              onFolder={folder => {
                choseDestination.current = true;
                setOpen(false);
                onFolder(folder);
              }}
            />
          </PopoverPopup>
        </Popover>
      </span>
    </>
  );
}
