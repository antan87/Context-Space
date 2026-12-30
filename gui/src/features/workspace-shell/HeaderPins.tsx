import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AtSign, ChevronDown, FileCode, FileText, Film, Globe, Pin, Plus, X } from 'lucide-react';
import { Button, IconButton, Input, Popover, PopoverPopup, PopoverTrigger } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import { extractServiceUrls, normalizeAddressInput } from '../../lib/places/browserUrl.js';
import { useWorkspaceServices } from '../services/serviceRequests.js';
import type { WorkspaceSection } from './destinations.js';
import {
  addSessionPin,
  formatPinCitation,
  isArtifactPinned,
  isSessionPinned,
  removePin,
  shortSessionLabel,
  toggleArtifactPin,
  toggleSessionPin,
  useWorkspacePins,
  type WorkspacePin,
} from './pinStore.js';

const ADD_BUTTON_PX = 32;
const OVERFLOW_BUTTON_PX = 56;

function estimateChipWidth(pin: WorkspacePin): number {
  return Math.min(164, Math.max(84, pin.label.length * 7 + 44));
}

function PinKindIcon({ pin, running }: { pin: WorkspacePin; running: boolean }) {
  if (pin.kind === 'session') {
    if (running) {
      return <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-[var(--state-done)]" />;
    }
    return <Globe aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (pin.fileKind === 'html') {
    return <FileCode aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (pin.fileKind === 'video') {
    return <Film aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  return <FileText aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />;
}

export interface HeaderArtifactItem {
  path: string;
  name: string;
  title: string;
  kind: string;
  modifiedAt: string;
}

export interface HeaderPinsProps {
  workspaceId: string;
  activeSection: WorkspaceSection;
  artifactCatalog?: {
    queryKey: readonly unknown[];
    fetch: (signal?: AbortSignal) => Promise<{ items: readonly HeaderArtifactItem[] }>;
  };
  onOpenSession: (url: string, label: string) => void;
  onOpenArtifact: (path: string, repo?: string) => void;
  onCiteInChat: (citation: string) => void;
}

/**
 * Option 1 pinning UI rendered inside the existing 44 px WorkspaceHeader middle slot (+0 px above Chat).
 * Excess pins collapse automatically into a `+N` overflow popover so the header stays one single row.
 */
export function HeaderPins({
  workspaceId,
  activeSection,
  artifactCatalog,
  onOpenSession,
  onOpenArtifact,
  onCiteInChat,
}: HeaderPinsProps) {
  const pins = useWorkspacePins(workspaceId);
  const hasPins = pins.length > 0;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [availableWidth, setAvailableWidth] = useState(0);
  const [addOpen, setAddOpen] = useState(false);
  const [overflowOpen, setOverflowOpen] = useState(false);
  const [filterText, setFilterText] = useState('');
  const [customPort, setCustomPort] = useState('');
  const [customError, setCustomError] = useState<string | null>(null);

  useEffect(() => {
    const node = containerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => setAvailableWidth(node.getBoundingClientRect().width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasPins]);

  const servicesQuery = useWorkspaceServices(workspaceId);
  const services = useMemo(
    () => extractServiceUrls(servicesQuery.data?.services, servicesQuery.data?.runningState),
    [servicesQuery.data?.services, servicesQuery.data?.runningState],
  );
  const runningUrls = useMemo(
    () => new Set(services.filter((svc) => svc.running).map((svc) => svc.url)),
    [services],
  );

  const catalogQuery = useQuery({
    queryKey: artifactCatalog?.queryKey ?? ['header-pins-artifacts', workspaceId],
    queryFn: ({ signal }) => artifactCatalog ? artifactCatalog.fetch(signal) : Promise.resolve<{ items: readonly HeaderArtifactItem[] }>({ items: [] }),
    enabled: addOpen && Boolean(artifactCatalog),
    staleTime: 60_000,
    retry: false,
  });

  const matchingArtifacts = useMemo(() => {
    const rawItems = catalogQuery.data?.items;
    const items = Array.isArray(rawItems) ? rawItems : [];
    const term = filterText.trim().toLowerCase();
    const filtered = term
      ? items.filter((item) => item.title.toLowerCase().includes(term) || item.path.toLowerCase().includes(term))
      : items;
    const rank = (kind: string) => (kind === 'html' ? 0 : kind === 'video' ? 1 : 2);
    return [...filtered]
      .sort((a, b) => rank(a.kind) - rank(b.kind) || b.modifiedAt.localeCompare(a.modifiedAt))
      .slice(0, 12);
  }, [catalogQuery.data?.items, filterText]);

  const { visiblePins, overflowPins } = useMemo(() => {
    if (pins.length === 0) return { visiblePins: [] as WorkspacePin[], overflowPins: [] as WorkspacePin[] };
    if (availableWidth <= 0) {
      // Initial render before measurement: show first few compactly if space exists, never wrap.
      return { visiblePins: pins.slice(0, 3), overflowPins: pins.slice(3) };
    }
    const maxInline = Math.max(0, availableWidth - ADD_BUTTON_PX - 8);
    let used = 0;
    let fitAll = true;
    for (const pin of pins) {
      used += estimateChipWidth(pin) + 4;
      if (used > maxInline) {
        fitAll = false;
        break;
      }
    }
    if (fitAll) return { visiblePins: [...pins], overflowPins: [] as WorkspacePin[] };

    const budget = Math.max(0, maxInline - OVERFLOW_BUTTON_PX);
    const vis: WorkspacePin[] = [];
    let spent = 0;
    for (const pin of pins) {
      const next = estimateChipWidth(pin) + 4;
      if (spent + next > budget) break;
      vis.push(pin);
      spent += next;
    }
    return { visiblePins: vis, overflowPins: pins.slice(vis.length) };
  }, [pins, availableWidth]);

  const openPin = (pin: WorkspacePin) => {
    if (pin.kind === 'session') onOpenSession(pin.url, pin.label);
    else onOpenArtifact(pin.path, pin.repo);
  };

  const citePin = (pin: WorkspacePin) => {
    onCiteInChat(`Regarding \`${formatPinCitation(pin)}\`: `);
  };

  const handleAddCustom = (event: FormEvent) => {
    event.preventDefault();
    const normalized = normalizeAddressInput(customPort);
    if (!normalized) {
      setCustomError('Enter a valid port (e.g. 5173) or http(s) URL.');
      return;
    }
    setCustomError(null);
    addSessionPin(workspaceId, normalized, shortSessionLabel(normalized));
    setCustomPort('');
  };

  return (
    <div
      ref={containerRef}
      role="toolbar"
      aria-label="Pinned sessions and artifacts"
      data-header-pins=""
      className={cn(
        'hidden items-center gap-1 overflow-hidden sm:flex',
        hasPins ? 'min-w-0 flex-1 justify-end' : 'shrink-0',
      )}
    >
      {visiblePins.map((pin) => {
        const running = pin.kind === 'session' && runningUrls.has(pin.url);
        const sectionActive =
          (pin.kind === 'session' && activeSection === 'browser')
          || (pin.kind === 'artifact' && activeSection === 'documents');
        return (
          <div
            key={pin.id}
            role="group"
            aria-label={pin.label}
            className={cn(
              'group inline-flex h-7 shrink-0 items-center rounded-md border bg-background/80 text-xs transition-colors',
              sectionActive
                ? 'border-border-hover hover:border-primary/60'
                : 'border-border hover:border-border-hover',
            )}
          >
            <button
              type="button"
              onClick={() => openPin(pin)}
              title={pin.kind === 'session' ? pin.url : (pin.repo ? `${pin.repo}/${pin.path}` : pin.path)}
              className="inline-flex h-full min-h-6 max-w-[14ch] items-center gap-1.5 px-2 font-medium text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
            >
              <PinKindIcon pin={pin} running={running} />
              <span className="truncate">{pin.label}</span>
            </button>
            <div className="flex max-w-0 items-center overflow-hidden opacity-0 transition-all duration-120 group-hover:max-w-14 group-hover:pr-0.5 group-hover:opacity-100 group-focus-within:max-w-14 group-focus-within:pr-0.5 group-focus-within:opacity-100">
              <button
                type="button"
                aria-label={`Cite ${pin.label} in chat`}
                title="Cite in chat"
                onClick={() => citePin(pin)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <AtSign className="size-3" aria-hidden="true" />
              </button>
              <button
                type="button"
                aria-label={`Unpin ${pin.label}`}
                title="Unpin"
                onClick={() => removePin(workspaceId, pin.id)}
                className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
              >
                <X className="size-3" aria-hidden="true" />
              </button>
            </div>
          </div>
        );
      })}

      {overflowPins.length > 0 && (
        <Popover open={overflowOpen} onOpenChange={setOverflowOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="outline"
                data-testid="header-pins-overflow"
                className="h-7 shrink-0 gap-1 px-2 text-xs tabular-nums"
                aria-label={visiblePins.length === 0 ? `Pinned (${pins.length})` : `${overflowPins.length} more pinned items`}
              />
            }
          >
            {visiblePins.length === 0 ? (
              <>
                <Pin className="size-3" aria-hidden="true" />
                <span>Pinned · {pins.length}</span>
              </>
            ) : (
              <>
                <span>+{overflowPins.length}</span>
                <ChevronDown className="size-3" aria-hidden="true" />
              </>
            )}
          </PopoverTrigger>
          <PopoverPopup align="start" className="w-72 p-2">
            <div className="mb-1 px-1.5 text-xs font-semibold text-muted-foreground">
              {visiblePins.length === 0 ? 'Pinned items' : 'More pinned items'}
            </div>
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {overflowPins.map((pin) => (
                <div
                  key={pin.id}
                  className="flex items-center gap-1 rounded-md border border-transparent px-1 py-0.5 hover:border-border hover:bg-muted/50"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOverflowOpen(false);
                      openPin(pin);
                    }}
                    className="flex min-h-7 min-w-0 flex-1 items-center gap-2 px-1 text-left text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                  >
                    <PinKindIcon pin={pin} running={pin.kind === 'session' && runningUrls.has(pin.url)} />
                    <span className="truncate font-medium">{pin.label}</span>
                  </button>
                  <IconButton
                    type="button"
                    size="xs"
                    label={`Cite ${pin.label} in chat`}
                    icon={<AtSign className="size-3" aria-hidden="true" />}
                    onClick={() => {
                      setOverflowOpen(false);
                      citePin(pin);
                    }}
                  />
                  <IconButton
                    type="button"
                    size="xs"
                    label={`Unpin ${pin.label}`}
                    icon={<X className="size-3" aria-hidden="true" />}
                    onClick={() => removePin(workspaceId, pin.id)}
                  />
                </div>
              ))}
            </div>
          </PopoverPopup>
        </Popover>
      )}

      <Popover open={addOpen} onOpenChange={(next) => { setAddOpen(next); if (!next) setCustomError(null); }}>
        <PopoverTrigger
          render={
            <button
              type="button"
              data-testid="header-pins-add"
              aria-label="Pin artifact or session"
              title="Pin artifact or localhost session"
              className="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
            />
          }
        >
          <Plus className="size-4" aria-hidden="true" />
        </PopoverTrigger>
        <PopoverPopup align="start" className="w-80 space-y-3 p-3">
          <div className="text-xs font-semibold text-foreground">Pin artifact or running session</div>

          <form onSubmit={handleAddCustom} className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Input
                value={customPort}
                onChange={(event) => {
                  setCustomPort(event.target.value);
                  if (customError) setCustomError(null);
                }}
                aria-label="Custom localhost port or URL"
                placeholder="Port (e.g. 5173) or URL"
                className="h-7 min-w-0 flex-1 font-mono text-xs"
              />
              <Button type="submit" size="xs" variant="default">Pin</Button>
            </div>
            {customError && <p role="alert" className="text-xs text-destructive">{customError}</p>}
          </form>

          {services.length > 0 && (
            <div className="space-y-1">
              <div className="text-xs font-medium text-muted-foreground">Services</div>
              {services.map((svc) => {
                const pinned = isSessionPinned(workspaceId, svc.url);
                return (
                  <button
                    key={`${svc.name}:${svc.port}`}
                    type="button"
                    aria-pressed={pinned}
                    onClick={() => toggleSessionPin(workspaceId, svc.url, `${svc.name} :${svc.port}`)}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      pinned ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border bg-card text-foreground hover:border-border-hover',
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn('size-2 shrink-0 rounded-full', svc.running ? 'bg-[var(--state-done)]' : 'bg-muted-foreground/50')}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{svc.name}</span>
                    <span className="shrink-0 font-mono text-xs text-muted-foreground">:{svc.port}</span>
                    <span className="shrink-0 text-xs">{pinned ? 'Pinned' : 'Pin'}</span>
                  </button>
                );
              })}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="text-xs font-medium text-muted-foreground">Artifacts</div>
            <Input
              value={filterText}
              onChange={(event) => setFilterText(event.target.value)}
              aria-label="Filter workspace artifacts to pin"
              placeholder="Filter wireframes, videos, docs…"
              className="h-7 text-xs"
            />
            <div className="max-h-48 space-y-1 overflow-y-auto">
              {matchingArtifacts.map((item) => {
                const pinned = isArtifactPinned(workspaceId, item.path);
                return (
                  <button
                    key={item.path}
                    type="button"
                    aria-pressed={pinned}
                    onClick={() => toggleArtifactPin(workspaceId, {
                      path: item.path,
                      label: item.name,
                      fileKind: item.kind,
                    })}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                      pinned ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border bg-card text-foreground hover:border-border-hover',
                    )}
                  >
                    {item.kind === 'html' ? (
                      <FileCode className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : item.kind === 'video' ? (
                      <Film className="size-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <FileText className="size-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span className="min-w-0 flex-1 truncate">{item.name}</span>
                    <span className="shrink-0 text-xs">{pinned ? 'Pinned' : 'Pin'}</span>
                  </button>
                );
              })}
              {!catalogQuery.isPending && matchingArtifacts.length === 0 && (
                <p className="py-2 text-center text-xs text-muted-foreground">No matching artifacts.</p>
              )}
            </div>
          </div>
        </PopoverPopup>
      </Popover>
    </div>
  );
}
