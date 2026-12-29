import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Button } from '../../design/index.js';
import { API_BASE } from '../../lib/apiBase.js';
import { useFeedConnected } from '../progress/useScreenFeed.js';
import { requestDocumentViewLink, type DocumentViewLinkResult } from '../../lib/requests/documentLinks.js';
import {
  buildWireframeFrameSrc,
  formatWireframeAnnotation,
  isWireframeAnnotateCancelled,
  parseWireframeElementPicked,
  postAnnotateMode,
  postFitMode,
  viewportWidthPx,
  type WireframePickedElement,
  type WireframeViewport,
} from './wireframeProtocol.js';
import { WireframeToolbar } from './WireframeToolbar.js';

export interface ReaderPageProps {
  workspaceId: string;
  path: string;
  raw: boolean;
  repo?: string;
  onViewUrlReady?: (url: string) => void;
  /** Sends a formatted element annotation straight to Chat. */
  onAskInCLI?: (text: string) => void;
  /** Opens the current /view/ link in the in-app Browser panel. */
  onOpenInBrowser?: (url: string, title?: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  /** Shows the slim wireframe review toolbar in rendered HTML mode. Defaults to true. */
  showToolbar?: boolean;
}

/**
 * Renders an HTML document inside the quiet reader using a read-only /view/<token>/<path> streaming link.
 * In rendered mode, the page loads in a sandboxed iframe with relative assets, scripts, Escape relay,
 * viewport presets, live reload, and optional click-to-annotate feedback to Chat.
 * In raw mode, the unrendered HTML source is loaded and displayed in a code block without the 1 MB preview limit.
 */
export function ReaderPage({
  workspaceId,
  path,
  raw,
  repo,
  onViewUrlReady,
  onAskInCLI,
  onOpenInBrowser,
  pinned = false,
  onTogglePin,
  showToolbar = true,
}: ReaderPageProps) {
  const queryClient = useQueryClient();
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const [viewport, setViewport] = useState<WireframeViewport>('fit');
  const [liveReload, setLiveReload] = useState(true);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [justReloaded, setJustReloaded] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [pickedElement, setPickedElement] = useState<WireframePickedElement | null>(null);

  const viewLinkQuery = useQuery<DocumentViewLinkResult, Error>({
    queryKey: ['document-view-link', workspaceId, repo, path],
    queryFn: ({ signal }) => requestDocumentViewLink(workspaceId, path, signal, repo),
    retry: 1,
    staleTime: Infinity,
    gcTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const viewUrl = viewLinkQuery.data?.url ?? null;
  const absoluteViewUrl = viewUrl ? `${API_BASE}${viewUrl}` : null;

  useEffect(() => {
    if (absoluteViewUrl && onViewUrlReady) {
      onViewUrlReady(absoluteViewUrl);
    }
  }, [absoluteViewUrl, onViewUrlReady]);

  // Subscribe to workspace live feed when live reload is active so file writes refresh the wireframe.
  useFeedConnected(workspaceId, !raw && liveReload && Boolean(absoluteViewUrl));

  useEffect(() => {
    if (raw || !liveReload || !absoluteViewUrl) return undefined;
    const seenUpdatedAt = new Map<string, number>();
    let debounceTimer: ReturnType<typeof setTimeout> | undefined;
    let badgeTimer: ReturnType<typeof setTimeout> | undefined;

    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== 'updated' || event.action.type !== 'success') return;
      const key = event.query.queryKey;
      if (!Array.isArray(key) || key[0] !== 'workspace-files' || key[1] !== workspaceId) return;
      const hash = event.query.queryHash;
      const updatedAt = event.query.state.dataUpdatedAt;
      const prev = seenUpdatedAt.get(hash);
      seenUpdatedAt.set(hash, updatedAt);
      if (prev === undefined || updatedAt <= prev) return;
      clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        setReloadSeq((n) => n + 1);
        setJustReloaded(true);
        clearTimeout(badgeTimer);
        badgeTimer = setTimeout(() => setJustReloaded(false), 2000);
      }, 250);
    });

    return () => {
      unsubscribe();
      clearTimeout(debounceTimer);
      clearTimeout(badgeTimer);
    };
  }, [queryClient, workspaceId, raw, liveReload, absoluteViewUrl]);

  // Sync fit and annotate modes to the iframe whenever toggled.
  useEffect(() => {
    postFitMode(iframeRef.current, viewport === 'fit');
  }, [viewport]);

  useEffect(() => {
    postAnnotateMode(iframeRef.current, annotating);
  }, [annotating]);

  // Receive element picks and cancel notifications only from this reader's own iframe.
  useEffect(() => {
    if (raw) return undefined;
    const onMessage = (event: MessageEvent) => {
      if (!iframeRef.current || event.source !== iframeRef.current.contentWindow) return;
      const picked = parseWireframeElementPicked(event.data);
      if (picked) {
        setAnnotating(false);
        setPickedElement(picked);
        return;
      }
      if (isWireframeAnnotateCancelled(event.data)) {
        setAnnotating(false);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [raw]);

  const handleFrameLoad = useCallback(() => {
    postFitMode(iframeRef.current, viewport === 'fit');
    if (annotating) {
      postAnnotateMode(iframeRef.current, true);
    }
  }, [viewport, annotating]);

  const handleReload = useCallback(() => {
    setReloadSeq((n) => n + 1);
    setJustReloaded(false);
  }, []);

  const handleSubmitAnnotation = useCallback((comment: string) => {
    if (!pickedElement || !onAskInCLI) return;
    const targetPath = repo ? `${repo}/${path}` : path;
    onAskInCLI(formatWireframeAnnotation(targetPath, pickedElement, comment));
    setPickedElement(null);
  }, [pickedElement, onAskInCLI, repo, path]);

  const rawTextQuery = useQuery<string, Error>({
    queryKey: ['document-raw-text', absoluteViewUrl],
    queryFn: async ({ signal }) => {
      const res = await fetch(absoluteViewUrl!, { signal });
      if (!res.ok) throw new Error(`Could not load document source (${res.status}).`);
      return res.text();
    },
    enabled: Boolean(raw && absoluteViewUrl),
    retry: 1,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  if (viewLinkQuery.isPending) {
    return (
      <div className="flex h-full items-center justify-center p-8">
        <p role="status" className="text-sm text-muted-foreground">Opening document…</p>
      </div>
    );
  }

  if (viewLinkQuery.isError || !viewLinkQuery.data || !absoluteViewUrl) {
    const errorMsg = viewLinkQuery.error?.message || 'Unable to open document.';
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
        <p role="alert" className="text-sm text-destructive">{errorMsg}</p>
        <Button size="sm" variant="outline" onClick={() => void viewLinkQuery.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  if (raw) {
    if (rawTextQuery.isPending) {
      return (
        <div className="flex h-full items-center justify-center p-8">
          <p role="status" className="text-sm text-muted-foreground">Loading source…</p>
        </div>
      );
    }

    if (rawTextQuery.isError) {
      return (
        <div className="flex h-full flex-col items-center justify-center gap-3 p-8">
          <p role="alert" className="text-sm text-destructive">
            {rawTextQuery.error?.message || 'Could not load source.'}
          </p>
          <Button size="sm" variant="outline" onClick={() => void rawTextQuery.refetch()}>
            Retry
          </Button>
        </div>
      );
    }

    return (
      <pre data-document-scroll="" className="size-full overflow-auto bg-muted/20 p-4 font-mono text-xs leading-relaxed text-foreground whitespace-pre-wrap break-words">
        {rawTextQuery.data}
      </pre>
    );
  }

  const widthPx = viewportWidthPx(viewport);
  const frameSrc = buildWireframeFrameSrc(absoluteViewUrl, reloadSeq);
  const iframe = (
    <iframe
      ref={iframeRef}
      title={`Preview of ${path}`}
      src={frameSrc}
      sandbox="allow-scripts allow-forms allow-modals allow-popups"
      referrerPolicy="no-referrer"
      onLoad={handleFrameLoad}
      className="min-h-0 size-full flex-1 border-0 bg-white"
    />
  );

  return (
    <div className="flex size-full min-h-0 min-w-0 flex-col">
      {showToolbar && (
        <WireframeToolbar
          viewport={viewport}
          onViewportChange={setViewport}
          liveReload={liveReload}
          onToggleLiveReload={() => setLiveReload((v) => !v)}
          justReloaded={justReloaded}
          onReload={handleReload}
          canAnnotate={Boolean(onAskInCLI)}
          annotating={annotating}
          onToggleAnnotate={() => {
            setPickedElement(null);
            setAnnotating((v) => !v);
          }}
          pickedElement={pickedElement}
          onSubmitAnnotation={handleSubmitAnnotation}
          onCancelAnnotation={() => setPickedElement(null)}
          onOpenInBrowser={onOpenInBrowser ? () => onOpenInBrowser(absoluteViewUrl, path.split('/').pop() ?? path) : undefined}
          pinned={pinned}
          onTogglePin={onTogglePin}
        />
      )}
      {widthPx ? (
        <div data-wireframe-stage="" data-viewport={viewport} className="min-h-0 flex-1 overflow-auto bg-muted/30 p-3">
          <div
            className="mx-auto flex h-full min-h-[420px] flex-col overflow-hidden rounded-card border border-border bg-white"
            style={{ width: `${widthPx}px` }}
          >
            {iframe}
          </div>
        </div>
      ) : (
        <div data-wireframe-stage="" data-viewport={viewport} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          {iframe}
        </div>
      )}
    </div>
  );
}
