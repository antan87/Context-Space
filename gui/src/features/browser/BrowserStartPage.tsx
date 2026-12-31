import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe, FileCode, History, Server, Trash2 } from 'lucide-react';
import { Button, Input } from '../../design/index.js';
import { apiFetch } from '../../lib/api/client.js';
import { API_BASE } from '../../lib/apiBase.js';
import { cn } from '../../lib/utils.js';
import { requestDocumentViewLink } from '../../lib/requests/documentLinks.js';
import { cleanDocumentCatalog, documentCatalogKey } from '../documents/documentsCatalog.js';
import { useWorkspaceServices } from '../services/serviceRequests.js';
import {
  extractServiceUrls,
  type RecentBrowserUrl,
} from '../../lib/places/browserUrl.js';

const QUICK_PORTS = [5173, 3000, 4173, 8080] as const;

export interface BrowserStartPageProps {
  workspaceId: string;
  recentUrls: readonly RecentBrowserUrl[];
  onOpenUrl: (url: string, title?: string) => void;
  onClearRecent: () => void;
}

/** Calm start page shown when no URL is loaded in the in-app Browser panel. */
export function BrowserStartPage({
  workspaceId,
  recentUrls,
  onOpenUrl,
  onClearRecent,
}: BrowserStartPageProps) {
  const [portInput, setPortInput] = useState('');
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [wireframeError, setWireframeError] = useState<string | null>(null);

  const servicesQuery = useWorkspaceServices(workspaceId);
  const serviceLinks = extractServiceUrls(servicesQuery.data?.services, servicesQuery.data?.runningState);

  const catalogQuery = useQuery({
    queryKey: documentCatalogKey(workspaceId),
    queryFn: async ({ signal }) => cleanDocumentCatalog(
      await apiFetch<unknown>(`/api/workspace/${encodeURIComponent(workspaceId)}/documents/catalog`, { signal }),
    ),
    staleTime: 60_000,
    retry: false,
  });

  const htmlWireframes = (catalogQuery.data?.items ?? []).filter((item) => item.kind === 'html').slice(0, 12);

  const handleOpenWireframe = async (path: string, title: string) => {
    setWireframeError(null);
    setOpeningPath(path);
    try {
      const link = await requestDocumentViewLink(workspaceId, path);
      onOpenUrl(`${API_BASE}${link.url}`, title);
    } catch (error) {
      setWireframeError(error instanceof Error ? error.message : 'Could not open wireframe.');
    } finally {
      setOpeningPath(null);
    }
  };

  const handleCustomSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!portInput.trim()) return;
    onOpenUrl(portInput.trim());
    setPortInput('');
  };

  return (
    <div className="min-h-0 flex-1 overflow-y-auto bg-background p-5">
      <div className="mx-auto max-w-3xl space-y-6">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-foreground">In-app Browser</h2>
          <p className="text-xs text-muted-foreground">
            Open a running localhost server, a workspace HTML wireframe, or any web page beside Chat.
          </p>
        </div>

        <form onSubmit={handleCustomSubmit} className="flex flex-wrap items-center gap-2">
          <Input
            value={portInput}
            onChange={(event) => setPortInput(event.target.value)}
            aria-label="Open localhost port or URL"
            placeholder="Enter port (e.g. 5173) or https:// URL"
            className="h-8 min-w-52 flex-1 font-mono text-xs"
          />
          <Button type="submit" size="sm" variant="default">Open</Button>
          <div className="flex flex-wrap items-center gap-1">
            {QUICK_PORTS.map((port) => (
              <Button
                key={port}
                type="button"
                size="xs"
                variant="outline"
                className="font-mono text-xs"
                onClick={() => onOpenUrl(`http://localhost:${port}/`, `localhost:${port}`)}
              >
                :{port}
              </Button>
            ))}
          </div>
        </form>

        <section className="space-y-2.5" aria-label="Workspace services">
          <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
            <Server className="size-3.5" aria-hidden="true" />
            <span>Services</span>
          </div>
          {serviceLinks.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {serviceLinks.map((svc) => (
                <button
                  key={`${svc.name}:${svc.port}`}
                  type="button"
                  onClick={() => onOpenUrl(svc.url, svc.name)}
                  className="flex flex-col gap-0.5 rounded-card border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-border-hover hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="flex items-center gap-2 text-xs font-medium text-foreground">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-2 shrink-0 rounded-full',
                        svc.running ? 'bg-[var(--state-done)]' : 'bg-muted-foreground/50',
                      )}
                    />
                    <span className="truncate">{svc.name}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {svc.running ? 'Running' : 'Stopped'}
                    </span>
                  </span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{svc.url}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="rounded-card border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
              No services with detected ports yet. Use a quick port above to preview any local dev server.
            </p>
          )}
        </section>

        <section className="space-y-2.5" aria-label="Workspace wireframes">
          <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
            <FileCode className="size-3.5" aria-hidden="true" />
            <span>Workspace wireframes</span>
          </div>
          {wireframeError && (
            <p role="alert" className="text-xs text-destructive">{wireframeError}</p>
          )}
          {htmlWireframes.length > 0 ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {htmlWireframes.map((item) => (
                <button
                  key={item.path}
                  type="button"
                  disabled={openingPath === item.path}
                  onClick={() => void handleOpenWireframe(item.path, item.title)}
                  className="flex flex-col gap-0.5 rounded-card border border-border bg-card px-3 py-2.5 text-left transition-colors hover:border-border-hover hover:shadow-card-hover focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-60"
                >
                  <span className="truncate text-xs font-medium text-foreground">{item.title}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">{item.path}</span>
                </button>
              ))}
            </div>
          ) : (
            <p className="rounded-card border border-dashed border-border px-3 py-3 text-xs text-muted-foreground">
              No HTML wireframes found in this workspace yet.
            </p>
          )}
        </section>

        {recentUrls.length > 0 && (
          <section className="space-y-2.5" aria-label="Recent URLs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
                <History className="size-3.5" aria-hidden="true" />
                <span>Recent</span>
              </div>
              <Button type="button" size="xs" variant="ghost" onClick={onClearRecent} className="gap-1 text-xs">
                <Trash2 className="size-3" aria-hidden="true" />
                Clear
              </Button>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {recentUrls.map((entry) => (
                <button
                  key={entry.url}
                  type="button"
                  onClick={() => onOpenUrl(entry.url, entry.title)}
                  className="flex items-center gap-2 rounded-md border border-border bg-card px-3 py-2 text-left text-xs transition-colors hover:border-border-hover focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-foreground">{entry.title}</span>
                    <span className="block truncate font-mono text-xs text-muted-foreground">{entry.url}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
