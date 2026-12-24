import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Maximize2 } from 'lucide-react';
import { ApiError } from '../../lib/api/client.js';
import { API_BASE } from '../../lib/apiBase.js';
import { requestDocumentViewLink } from '../board/boardActions.js';
import type { MadeFile } from './chatFiles.js';

/**
 * The page around an agent's page. The server's locked link keeps the page from loading or sending anything; what is left is
 * that a script can take its own frame to another address, and only the page around a frame can forbid that.
 */
export function lockedFrame(url: string): string {
  const folder = url.slice(0, url.indexOf('/', url.indexOf('/view/') + '/view/'.length) + 1);
  const safe = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; frame-src ${safe(folder)}">`
    + '<style>html,body{margin:0;height:100%;overflow:hidden}iframe{display:block;width:100%;height:100%;border:0}</style>'
    + `<iframe sandbox="allow-scripts" referrerpolicy="no-referrer" tabindex="-1" src="${safe(url)}"></iframe>`;
}

/** The server keeps a link for 24 hours. */
const LINK_AGE = 23 * 60 * 60_000;

/** The server's answer about this file, as opposed to a request that did not get through. */
const isRefused = (error: unknown) => error instanceof ApiError && (error.status === 400 || error.status === 404);

/** A page an agent made, running small inside the message; a click opens it large beside the chat. */
export function LivePage({ workspaceId, file, onOpen, onRefused }: {
  workspaceId: string;
  file: MadeFile;
  onOpen: (path: string) => void;
  /** The page is gone or cannot be shown. */
  onRefused: () => void;
}) {
  const { path, name, repo } = file;
  const card = useRef<HTMLButtonElement>(null);
  const [near, setNear] = useState(false);
  // A page runs only while it is on or near the screen: a long chat can hold many.
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), { rootMargin: '300px' });
    observer.observe(card.current!);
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
  return (
    <button ref={card} type="button" aria-label={`Open ${name}`} title={path} data-live-page="" onClick={() => onOpen(path)}
      className="group w-full max-w-md overflow-hidden rounded-card border border-border bg-card text-left hover:border-border-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {/* Drawn at twice the size and scaled down, so the page has the room of a page. The click is the card's. */}
      <span className="pointer-events-none block h-44 overflow-hidden border-b border-border bg-white" aria-hidden inert>
        {near && url && (
          <iframe key={url} title={`Page ${name}`} sandbox="allow-scripts" referrerPolicy="no-referrer" tabIndex={-1} srcDoc={lockedFrame(url)}
            className="h-[200%] w-[200%] origin-top-left scale-50 border-0" />
        )}
      </span>
      <span className="flex items-center gap-2 px-3 py-2 text-xs">
        <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{repo ? `Page · ${repo}` : 'Page'}</span>
        <Maximize2 className="size-3.5 shrink-0 text-muted-foreground group-hover:text-foreground" aria-hidden />
      </span>
    </button>
  );
}
