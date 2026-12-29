import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Globe } from 'lucide-react';
import { API_BASE } from '../lib/apiBase.js';
import { lockedFrame } from '../lib/lockedFrame.js';
import { cn } from '../lib/utils.js';
import { requestDocumentViewLink } from '../features/board/boardActions.js';

/** The server keeps a link for 24 hours. */
const LINK_AGE = 23 * 60 * 60_000;

export interface HtmlThumbnailProps {
  workspaceId: string;
  path: string;
  repo?: string;
  className?: string;
}

/**
 * Lazy, non-interactive scaled thumbnail of an HTML artifact rendered inside a locked sandboxed frame.
 * Uses `<span>` so it can sit validly inside clickable card `<button>` elements.
 */
export function HtmlThumbnail({ workspaceId, path, repo, className }: HtmlThumbnailProps) {
  const hostRef = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);

  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setNear(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const linkQuery = useQuery({
    queryKey: ['html-thumbnail-link', workspaceId, repo ?? '', path],
    queryFn: ({ signal }) => requestDocumentViewLink(workspaceId, path, signal, repo, true),
    enabled: near,
    staleTime: LINK_AGE,
    gcTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const url = linkQuery.data
    ? new URL(`${API_BASE}${linkQuery.data.url}?frame=1`, window.location.href).href
    : null;

  return (
    <span
      ref={hostRef}
      aria-hidden="true"
      data-html-thumbnail=""
      className={cn(
        'pointer-events-none relative block overflow-hidden bg-muted/40 select-none',
        className,
      )}
    >
      {near && url ? (
        <iframe
          key={url}
          title=""
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          tabIndex={-1}
          srcDoc={lockedFrame(url)}
          className="h-[400%] w-[400%] origin-top-left scale-25 border-0 bg-white"
        />
      ) : (
        <span className="flex size-full items-center justify-center text-muted-foreground">
          <Globe aria-hidden="true" className="size-4" />
        </span>
      )}
    </span>
  );
}
