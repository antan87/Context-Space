import { useRef, type ReactNode, type RefObject } from 'react';
import { ChevronDown, FilePlus, FolderPlus, Plus, Search, Upload, X } from 'lucide-react';
import { Button, IconButton, Input, Menu, MenuItem, MenuPopup, MenuTrigger, Spinner } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { ARTIFACTS_LABEL } from '../workspace-shell/destinations.js';
import { DocumentsNavPopup, type DocumentsNavigation } from './DocumentsNavRail.js';

/** The page's title, Search, Upload and New. While a document is open it is one slim row above it. */
export function DocumentsHeader({
  reading, navigation, railVisible, onShowRail, panelActions, searchRef, query, onSearch, onClearSearch,
  readOnly, uploading, onUpload, newTriggerRef, onNewDocument, onNewFolder,
}: {
  reading: boolean;
  navigation: DocumentsNavigation;
  railVisible: boolean;
  onShowRail: () => void;
  panelActions?: ReactNode;
  searchRef: RefObject<HTMLInputElement | null>;
  query: string;
  onSearch: (query: string) => void;
  onClearSearch: () => void;
  readOnly: boolean;
  uploading: boolean;
  onUpload: (files: FileList) => void;
  newTriggerRef: RefObject<HTMLButtonElement | null>;
  onNewDocument: () => void;
  onNewFolder: () => void;
}) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  return (
    <header className={cn('flex w-full max-w-[55rem] shrink-0 flex-wrap items-start gap-2 px-4 pt-5 @[48rem]:px-6',
      reading && 'max-w-none items-center border-b border-border py-2')}>
      <div className="min-w-0 flex-1">
        <h2 className="text-lg font-semibold">{ARTIFACTS_LABEL}</h2>
        {!reading && <p className="text-sm text-muted-foreground">What you and the AI wrote for this work, and docs that changed in its repos.</p>}
      </div>
      {!reading && <div className="flex shrink-0 items-center gap-1">
        <DocumentsNavPopup {...navigation} railVisible={railVisible} onShowRail={onShowRail} />
        {panelActions}
      </div>}
      <div className={cn('flex w-full min-w-0 flex-wrap items-center gap-2', reading && '@[46rem]:w-auto @[46rem]:flex-nowrap')}>
        <div className={cn('relative order-2 min-w-0 basis-full @[34rem]:order-none @[34rem]:basis-auto @[34rem]:flex-[1_1_16rem]', reading && '@[46rem]:w-80 @[46rem]:flex-none')}>
          <Search
            aria-hidden="true"
            className="pointer-events-none absolute left-2.5 top-1/2 z-10 size-3.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            ref={searchRef}
            type="search"
            size="sm"
            value={query}
            onChange={(event) => onSearch(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && query) {
                event.preventDefault();
                event.stopPropagation();
                onClearSearch();
              }
            }}
            placeholder="Search by title, author or path"
            aria-label="Search by title, author or path"
            className={cn('w-full pl-8 sm:text-[length:var(--type-ui-size)]', query ? 'pr-7' : 'pr-0.5')}
          />
          {query && (
            <IconButton
              size="xs"
              label="Clear search"
              icon={<X />}
              onClick={onClearSearch}
              className="absolute right-0.5 top-1/2 z-10 -translate-y-1/2"
            />
          )}
        </div>
        {!readOnly && (
          <div className="flex shrink-0 flex-wrap items-center gap-1.5">
            <Button type="button" size="sm" variant="outline" data-testid="upload-document-button"
              disabled={uploading} onClick={() => fileInputRef.current?.click()}>
              {uploading ? <Spinner aria-hidden="true" className="size-3.5" /> : <Upload aria-hidden="true" />}
              <span>{uploading ? 'Uploading…' : 'Upload'}</span>
            </Button>
            <Menu>
              <MenuTrigger ref={newTriggerRef} render={<Button size="sm" variant={reading ? 'outline' : 'default'} />}>
                <Plus aria-hidden="true" /> New <ChevronDown aria-hidden="true" />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem data-testid="new-document-button" onClick={onNewDocument}><FilePlus aria-hidden="true" /> Document</MenuItem>
                <MenuItem data-testid="new-folder-button" onClick={onNewFolder}><FolderPlus aria-hidden="true" /> Folder</MenuItem>
              </MenuPopup>
            </Menu>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              className="hidden"
              aria-hidden="true"
              tabIndex={-1}
              onChange={(event) => {
                if (event.target.files && event.target.files.length > 0) {
                  onUpload(event.target.files);
                }
                event.target.value = '';
              }}
            />
          </div>
        )}
        {reading && panelActions}
      </div>
    </header>
  );
}
