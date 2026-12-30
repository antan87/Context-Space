import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { ExternalLink, X } from 'lucide-react';
import { Button } from '../../design/index.js';
import type { AskLine } from '../../lib/content/askText.js';
import { browserRequests, useBrowserRequest } from '../workspace-shell/openRequests.js';
import { shortSessionLabel, toggleSessionPin, useWorkspacePins } from '../workspace-shell/pinStore.js';
import { BrowserStartPage } from './BrowserStartPage.js';
import { BrowserToolbar } from './BrowserToolbar.js';
import {
  BROWSER_VIEWPORT_WIDTHS,
  clearRecentBrowserUrls,
  formatBrowserChatCitation,
  isLocalDevUrl,
  isSameOriginViewUrl,
  loadRecentBrowserUrls,
  normalizeAddressInput,
  recordRecentBrowserUrl,
  type BrowserViewport,
  type RecentBrowserUrl,
} from '../../lib/places/browserUrl.js';
import { mergeDesktopBrowserState, shouldApplyNavigationError, toStartPageState } from './desktopBrowserState.js';
import { useDesktopBrowserBounds } from './useDesktopBrowserBounds.js';

export interface BrowserViewProps {
  workspaceId: string;
  active: boolean;
  panelActions?: ReactNode;
  askInCLI?: (context: string | AskLine) => void;
  /** Optional pin controls wired from WorkspaceHeader's Option 1 pin store. */
  isUrlPinned?: (url: string) => boolean;
  onTogglePinUrl?: (url: string, label?: string) => void;
}

/**
 * In-app Browser panel beside Chat.
 * In Electron desktop builds, embeds an isolated `WebContentsView` with no preload script.
 * In web mode, falls back to a sandboxed iframe with history tracking and external-site notice.
 */
export function BrowserView({
  workspaceId,
  active,
  panelActions,
  askInCLI,
  isUrlPinned,
  onTogglePinUrl,
}: BrowserViewProps) {
  const desktopBrowser = typeof window !== 'undefined' ? window.contextspaceBridge?.browser : undefined;
  const isDesktop = Boolean(desktopBrowser);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const [viewport, setViewport] = useState<BrowserViewport>('fill');
  const [recentUrls, setRecentUrls] = useState<RecentBrowserUrl[]>(() => loadRecentBrowserUrls(workspaceId));
  const [error, setError] = useState<string | null>(null);
  const [dismissedFrameNote, setDismissedFrameNote] = useState(false);

  // Web fallback history state
  const [history, setHistory] = useState<string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const [reloadSeq, setReloadSeq] = useState(0);
  const [webTitle, setWebTitle] = useState('');

  // Desktop Electron native state
  const [desktopState, setDesktopState] = useState<ContextSpaceDesktopBrowserState | null>(null);
  const desktopStateRef = useRef<ContextSpaceDesktopBrowserState | null>(null);
  // The page behind the start page keeps sending its URL and title until the user opens one again.
  const onStartPageRef = useRef(false);

  const applyDesktopState = useCallback((incoming: ContextSpaceDesktopBrowserState) => {
    const prev = desktopStateRef.current;
    const next = mergeDesktopBrowserState(prev, onStartPageRef.current ? toStartPageState(incoming) : incoming);
    if (next === prev) return false;
    desktopStateRef.current = next;
    setDesktopState(next);
    return true;
  }, []);

  const currentUrl = isDesktop
    ? (desktopState?.url ?? '')
    : (historyIndex >= 0 ? (history[historyIndex] ?? '') : '');
  const currentTitle = isDesktop ? (desktopState?.title ?? '') : webTitle;
  const canGoBack = isDesktop ? Boolean(desktopState?.canGoBack) : historyIndex > 0;
  const canGoForward = isDesktop ? Boolean(desktopState?.canGoForward) : historyIndex >= 0 && historyIndex < history.length - 1;
  const loading = isDesktop ? Boolean(desktopState?.loading) : false;

  useEffect(() => {
    setRecentUrls(loadRecentBrowserUrls(workspaceId));
  }, [workspaceId]);

  useEffect(() => {
    if (!desktopBrowser) return undefined;
    desktopStateRef.current = null;
    onStartPageRef.current = false;
    setDesktopState(null);
    let mounted = true;
    void desktopBrowser.getState(workspaceId).then((state) => {
      if (mounted) applyDesktopState(state);
    });
    const unsubscribe = desktopBrowser.onState((state) => {
      if (state.workspaceId !== workspaceId) return;
      if (!applyDesktopState(state) || onStartPageRef.current) return;
      if (state.error) setError(state.error);
      if (state.url && !state.loading) {
        setRecentUrls(recordRecentBrowserUrl(workspaceId, { url: state.url, title: state.title || state.url }));
      }
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [desktopBrowser, workspaceId, applyDesktopState]);

  const navigate = useCallback((rawInput: string, title?: string) => {
    const normalized = normalizeAddressInput(rawInput);
    if (!normalized) {
      setError('Enter a valid localhost port, /view/ link, or http(s) URL. ContextSpace API routes cannot be opened here.');
      return;
    }
    setError(null);
    setDismissedFrameNote(false);
    setRecentUrls(recordRecentBrowserUrl(workspaceId, { url: normalized, title: title ?? normalized }));

    if (desktopBrowser) {
      onStartPageRef.current = false;
      void desktopBrowser.navigate(workspaceId, normalized).then((result) => {
        if (result.state) applyDesktopState(result.state);
        if (onStartPageRef.current) return;
        if (shouldApplyNavigationError(desktopStateRef.current, result) && result.error) {
          setError(result.error);
        }
      });
      return;
    }

    setWebTitle(title ?? normalized);
    setHistory((prev) => {
      const next = [...prev.slice(0, historyIndex + 1), normalized];
      setHistoryIndex(next.length - 1);
      return next;
    });
  }, [desktopBrowser, workspaceId, historyIndex, applyDesktopState]);

  // Consume openInAppBrowser requests (Header pins, WireframeToolbar, LivePage).
  const browserRequest = useBrowserRequest(workspaceId);
  useEffect(() => {
    if (!active || !browserRequest) return;
    const { url, title } = browserRequest.request;
    browserRequests.acknowledge(workspaceId, browserRequest.id);
    navigate(url, title);
  }, [active, browserRequest, workspaceId, navigate]);

  const handleHome = useCallback(() => {
    setError(null);
    if (desktopBrowser) {
      onStartPageRef.current = true;
      void desktopBrowser.stop(workspaceId);
      void desktopBrowser.setBounds(workspaceId, { x: 0, y: 0, width: 0, height: 0, viewportWidth: null }, false);
      const prev = desktopStateRef.current;
      const next = prev ? toStartPageState(prev) : null;
      desktopStateRef.current = next;
      setDesktopState(next);
      return;
    }
    setHistory([]);
    setHistoryIndex(-1);
    setWebTitle('');
  }, [desktopBrowser, workspaceId]);

  const handleBack = useCallback(() => {
    if (desktopBrowser) {
      onStartPageRef.current = false;
      void desktopBrowser.back(workspaceId);
      return;
    }
    setHistoryIndex((idx) => (idx > 0 ? idx - 1 : idx));
  }, [desktopBrowser, workspaceId]);

  const handleForward = useCallback(() => {
    if (desktopBrowser) {
      onStartPageRef.current = false;
      void desktopBrowser.forward(workspaceId);
      return;
    }
    setHistoryIndex((idx) => (idx >= 0 && idx < history.length - 1 ? idx + 1 : idx));
  }, [desktopBrowser, workspaceId, history.length]);

  const handleReload = useCallback(() => {
    setError(null);
    if (desktopBrowser) {
      void desktopBrowser.reload(workspaceId);
      return;
    }
    setReloadSeq((n) => n + 1);
  }, [desktopBrowser, workspaceId]);

  const handleStop = useCallback(() => {
    if (desktopBrowser) void desktopBrowser.stop(workspaceId);
  }, [desktopBrowser, workspaceId]);

  const widthPx = viewport === 'fill' ? null : BROWSER_VIEWPORT_WIDTHS[viewport];

  useDesktopBrowserBounds({
    workspaceId,
    hostRef,
    stageRef,
    active,
    hasUrl: Boolean(currentUrl),
    viewportWidth: widthPx,
    enabled: isDesktop,
  });

  const isView = currentUrl ? isSameOriginViewUrl(currentUrl) : false;
  const showExternalNote = !isDesktop && Boolean(currentUrl) && !isView && !isLocalDevUrl(currentUrl) && !dismissedFrameNote;
  const pins = useWorkspacePins(workspaceId);
  const pinned = currentUrl
    ? (isUrlPinned ? isUrlPinned(currentUrl) : pins.some((pin) => pin.kind === 'session' && pin.url === currentUrl))
    : false;
  const handleTogglePin = currentUrl
    ? () => {
        if (onTogglePinUrl) onTogglePinUrl(currentUrl, currentTitle || undefined);
        else toggleSessionPin(workspaceId, currentUrl, currentTitle || shortSessionLabel(currentUrl));
      }
    : undefined;

  const frameSandbox = isView
    ? 'allow-scripts allow-forms allow-modals allow-popups'
    : 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals';

  return (
    <div data-browser-panel="" className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background">
      <BrowserToolbar
        currentUrl={currentUrl}
        canGoBack={canGoBack}
        canGoForward={canGoForward}
        loading={loading}
        viewport={viewport}
        onViewportChange={setViewport}
        onNavigate={(raw) => navigate(raw)}
        onBack={handleBack}
        onForward={handleForward}
        onReload={handleReload}
        onStop={handleStop}
        onHome={handleHome}
        isDesktop={isDesktop}
        devToolsOpen={Boolean(desktopState?.devToolsOpen)}
        onToggleDevTools={desktopBrowser ? () => void desktopBrowser.toggleDevTools(workspaceId) : undefined}
        onSendToChat={askInCLI && currentUrl ? () => askInCLI({ line: formatBrowserChatCitation(currentUrl, currentTitle), preserveFocus: false }) : undefined}
        pinned={pinned}
        onTogglePin={handleTogglePin}
        panelActions={panelActions}
      />

      {error && (
        <div role="alert" className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-destructive/10 px-3 py-1.5 text-xs text-destructive">
          <span className="min-w-0 flex-1 break-words">{error}</span>
          <Button type="button" size="xs" variant="ghost" onClick={() => setError(null)} aria-label="Dismiss browser error">
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}

      {showExternalNote && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 truncate">Some external sites block framing in web mode.</span>
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex shrink-0 items-center gap-1 font-medium text-primary hover:underline"
          >
            <ExternalLink className="size-3" aria-hidden="true" />
            Open in tab
          </a>
          <Button type="button" size="xs" variant="ghost" aria-label="Dismiss notice" onClick={() => setDismissedFrameNote(true)}>
            <X className="size-3" aria-hidden="true" />
          </Button>
        </div>
      )}

      {!currentUrl ? (
        <BrowserStartPage
          workspaceId={workspaceId}
          recentUrls={recentUrls}
          onOpenUrl={(url, title) => navigate(url, title)}
          onClearRecent={() => {
            clearRecentBrowserUrls(workspaceId);
            setRecentUrls([]);
          }}
        />
      ) : (
        <div
          ref={stageRef}
          data-browser-stage=""
          data-viewport={viewport}
          className={widthPx ? 'min-h-0 flex-1 overflow-auto bg-muted/30 p-3' : 'flex min-h-0 flex-1 flex-col overflow-hidden bg-white'}
        >
          <div
            ref={hostRef}
            className={widthPx
              ? (isDesktop
                ? 'mx-auto flex h-full min-h-0 max-w-full flex-col overflow-hidden rounded-card border border-border bg-white'
                : 'mx-auto flex h-full min-h-[420px] flex-col overflow-hidden rounded-card border border-border bg-white')
              : 'flex size-full min-h-0 flex-1 flex-col'}
            style={widthPx ? { width: `${widthPx}px` } : undefined}
          >
            {isDesktop ? (
              <div className="flex size-full items-center justify-center bg-muted/20 text-xs text-muted-foreground">
                {loading ? 'Loading page…' : currentUrl}
              </div>
            ) : (
              <iframe
                key={`${currentUrl}#${reloadSeq}`}
                title={currentTitle || `Browser preview of ${currentUrl}`}
                src={currentUrl}
                sandbox={frameSandbox}
                referrerPolicy="no-referrer"
                className="min-h-0 size-full flex-1 border-0 bg-white"
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}
