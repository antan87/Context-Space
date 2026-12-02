import { useRef, useState } from 'react';
import { ArrowLeft, FileImage, FileText, Folder, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { Button, IconButton, Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { DocumentCatalogFolder, DocumentCatalogItem } from './documentsCatalog.js';

export interface DocumentsNavigation {
  backLabel: string;
  folderLabel: string;
  openPath: string;
  folders: DocumentCatalogFolder[];
  files: DocumentCatalogItem[];
  emptyMessage?: string;
  onBack: () => void;
  onFolder: (folder: string) => void;
  onFile: (file: DocumentCatalogItem, opener: HTMLElement) => void;
}

const rowClass = 'h-auto min-h-8 w-full justify-start gap-2 whitespace-normal px-2 py-1 text-left';

function NavigationRows({ openPath, folders, files, emptyMessage, onFolder, onFile }: Pick<
  DocumentsNavigation, 'openPath' | 'folders' | 'files' | 'emptyMessage' | 'onFolder' | 'onFile'
>) {
  if (emptyMessage && folders.length === 0 && files.length === 0) {
    return <p className="px-2 py-1 text-xs text-muted-foreground">{emptyMessage}</p>;
  }

  return (
    <ul className="space-y-0.5">
      {folders.map(folder => (
        <li key={folder.path}>
          <Button size="sm" variant="ghost" className={rowClass} onClick={() => onFolder(folder.path)}>
            <Folder aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 break-words">{folder.name}</span>
          </Button>
        </li>
      ))}
      {files.map(file => {
        const active = file.path === openPath;
        const Icon = file.kind === 'image' ? FileImage : FileText;
        return (
          <li key={file.path}>
            <Button
              size="sm"
              variant="ghost"
              aria-current={active ? 'page' : undefined}
              data-doc-nav-path={file.path}
              title={file.path}
              className={cn(rowClass, active && 'border-primary/50 bg-accent text-accent-foreground')}
              onClick={event => onFile(file, event.currentTarget)}
            >
              <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0">
                <span className="block break-words">{file.title}</span>
                {file.name !== file.title && <span className="block break-words text-xs font-normal text-muted-foreground">{file.name}</span>}
              </span>
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

export function DocumentsNavRail({ backLabel, folderLabel, onBack, onHide, ...rows }: DocumentsNavigation & { onHide: () => void }) {
  return (
    <nav
      aria-label="Document navigation"
      data-documents-nav-rail=""
      className="hidden min-h-0 w-64 shrink-0 flex-col border-r border-border bg-card/60 @[56rem]:flex"
    >
      <div className="flex items-center justify-between gap-1 border-b border-border p-2">
        <Button size="sm" variant="ghost" aria-label="Close document" title={backLabel} className="min-w-0 justify-start gap-1 px-2" onClick={onBack}>
          <ArrowLeft aria-hidden="true" className="shrink-0" />
          <span className="truncate">{backLabel}</span>
        </Button>
        <IconButton size="sm" label="Hide document navigation" icon={<PanelLeftClose />} onClick={onHide} />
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
        <IconButton size="xs" className="hidden @[56rem]:inline-flex" label="Show document navigation" icon={<PanelLeftOpen />} onClick={onShowRail} />
      )}
      <span className="inline-flex shrink-0 @[56rem]:hidden">
        <Popover open={open} onOpenChange={(next) => {
          if (next) choseDestination.current = false;
          setOpen(next);
        }}>
          <PopoverTrigger
            render={<IconButton size="xs" label="Browse documents in folder" icon={<PanelLeftOpen />} />}
          />
          <PopoverPopup align="start" finalFocus={() => !choseDestination.current} className="w-64 max-w-[calc(100vw-2rem)]" viewportClassName="px-2 py-2">
            <PopoverTitle className="truncate px-2 py-1 text-xs text-muted-foreground">{folderLabel}</PopoverTitle>
            <NavigationRows
              {...navigation}
              onFile={(file, opener) => {
                if (file.path === navigation.openPath) return;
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
