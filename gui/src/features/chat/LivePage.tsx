import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe, Maximize2, Pin } from 'lucide-react';
import { Button, IconButton } from '../../design/index.js';
import { ApiError } from '../../lib/api/client.js';
import { API_BASE } from '../../lib/apiBase.js';
import { lockedFrame } from '../../lib/lockedFrame.js';
import { requestDocumentViewLink } from '../board/boardActions.js';
import { toggleArtifactPin, useWorkspacePins } from '../workspace-shell/pinStore.js';
import type { MadeFile } from './chatFiles.js';

export { lockedFrame };

/** The server keeps a link for 24 hours. */
const LINK_AGE = 23 * 60 * 60_000;

/** The server's answer about this file, as opposed to a request that did not get through. */
const isRefused = (error: unknown) => error instanceof ApiError && (error.status === 400 || error.status === 404);

/** A page an agent made, previewed inside the message with optional inline interaction; opens large beside the chat. */
export function LivePage({ workspaceId, file, onOpen, onRefused, onOpenInBrowser, pinned = false, onTogglePin }: {
  workspaceId: string;
  file: MadeFile;
  onOpen: (path: string) => void;
  /** The page is gone or cannot be shown. */
  onRefused: () => void;
  /** Optional handoff to open the /view/ URL in the in-app Browser panel. */
  onOpenInBrowser?: (url: string, title?: string) => void;
  pinned?: boolean;
  onTogglePin?: () => void;
}) {
  const { path, name, repo } = file;
  const card = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [interactive, setInteractive] = useState(false);
  const pins = useWorkspacePins(workspaceId);
  const relPath = repo && path.startsWith(`${repo}/`) ? path.slice(repo.length + 1) : path;
  const effectivePinned = onTogglePin
    ? pinned
    : pins.some((pin) => pin.kind === 'artifact' && pin.path === relPath && (pin.repo || undefined) === (repo || undefined));
  const handleTogglePin = onTogglePin ?? (() => {
    toggleArtifactPin(workspaceId, { path: relPath, repo, label: name, fileKind: 'html' });
  });
  // A page runs only while it is on or near the screen: a long chat can hold many.
  useEffect(() => {
    const node = card.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), { rootMargin: '300px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const link = useQuery({
    queryKey: ['chat-page-link', workspaceId, path, file.entry],
    queryFn: ({ signal }) => requestDocumentViewLink(workspaceId, repo ? path.slice(repo.length + 1) : path, signal, repo, true),
    enabled: near,
    // After these tries, the next time the card comes on screen asks again.
    retry: (failures, error) => failures < 3 && !isRefused(error),
    staleTime: LINK_AGE,
    refetchInterval: LINK_AGE,
    gcTime: 60_000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const refused = useRef(onRefused);
  useEffect(() => { refused.current = onRefused; });
  useEffect(() => { if (isRefused(link.error)) refused.current(); }, [link.error]);
  const url = link.data && new URL(`${API_BASE}${link.data.url}?frame=1&entry=${file.entry}`, window.location.href).href;
  const rawViewUrl = link.data && new URL(`${API_BASE}${link.data.url}`, window.location.href).href;
  return (
    <div
      ref={card}
      data-live-page=""
      className="group w-full max-w-md overflow-hidden rounded-card border border-border bg-card text-left transition-colors hover:border-border-hover"
    >
      {/* Scaled preview at rest (click opens beside chat); expands to interactive full-scale iframe when toggled. */}
      <div className={interactive ? 'relative h-72 overflow-hidden border-b border-border bg-white' : 'relative h-44 overflow-hidden border-b border-border bg-white'}>
        {near && url && (
          interactive ? (
            <iframe
              key={`${url}-interactive`}
              title={`Interactive page ${name}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              srcDoc={lockedFrame(url)}
              className="size-full border-0"
            />
          ) : (
            <iframe
              key={url}
              title={`Page ${name}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              tabIndex={-1}
              srcDoc={lockedFrame(url)}
              className="pointer-events-none h-[200%] w-[200%] origin-top-left scale-50 border-0"
              inert
            />
          )
        )}
        {!interactive && (
          <button
            type="button"
            aria-label={`Open ${name}`}
            title={path}
            onClick={() => onOpen(path)}
            className="absolute inset-0 cursor-pointer focus-visible:outline-2 focus-visible:outline-ring focus-visible:-outline-offset-2"
          />
        )}
      </div>
      <div className="flex items-center gap-1 px-2.5 py-1.5 text-xs">
        <button
          type="button"
          onClick={() => onOpen(path)}
          title={path}
          className="min-w-0 flex-1 truncate text-left font-medium text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
        >
          {name}
        </button>
        <Button
          type="button"
          size="xs"
          variant={interactive ? 'secondary' : 'ghost'}
          aria-pressed={interactive}
          aria-label={interactive ? `Exit interactive preview of ${name}` : `Interact with ${name} inline`}
          onClick={() => setInteractive((value) => !value)}
          className="h-6 shrink-0 gap-1 px-1.5 text-xs"
        >
          {interactive ? 'Lock' : 'Interact'}
        </Button>
        {onOpenInBrowser && rawViewUrl && (
          <IconButton
            type="button"
            size="xs"
            label={`Open ${name} in Browser`}
            icon={<Globe className="size-3.5" aria-hidden="true" />}
            onClick={() => onOpenInBrowser(rawViewUrl, name)}
          />
        )}
        <IconButton
          type="button"
          size="xs"
          label={effectivePinned ? `Unpin ${name}` : `Pin ${name}`}
          aria-pressed={effectivePinned}
          icon={<Pin className={effectivePinned ? 'size-3.5 text-primary' : 'size-3.5'} aria-hidden="true" />}
          onClick={handleTogglePin}
        />
        <IconButton
          type="button"
          size="xs"
          label={`Open ${name} beside chat`}
          icon={<Maximize2 className="size-3.5" aria-hidden="true" />}
          onClick={() => onOpen(path)}
        />
      </div>
    </div>
  );
}
