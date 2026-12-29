import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Maximize2, Pause, Pin, Play } from 'lucide-react';
import { Button, IconButton } from '../../design/index.js';
import { ApiError } from '../../lib/api/client.js';
import { API_BASE } from '../../lib/apiBase.js';
import { requestDocumentViewLink } from '../board/boardActions.js';
import { toggleArtifactPin, useWorkspacePins } from '../workspace-shell/pinStore.js';
import { formatVideoTime } from '../video/videoTime.js';
import type { MadeFile } from './chatFiles.js';

const LINK_AGE = 23 * 60 * 60_000;
const isRefused = (error: unknown) => error instanceof ApiError && (error.status === 400 || error.status === 404);

/** Inline Chat video preview card streamed over `/view/<token>/...`; opens full VideoReviewer beside Chat. */
export function LiveVideo({ workspaceId, file, onOpen, onRefused }: {
  workspaceId: string;
  file: MadeFile;
  onOpen: (path: string) => void;
  onRefused: () => void;
}) {
  const { path, name, repo } = file;
  const cardRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [near, setNear] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const pins = useWorkspacePins(workspaceId);
  const relPath = repo && path.startsWith(`${repo}/`) ? path.slice(repo.length + 1) : path;
  const pinned = pins.some((pin) => pin.kind === 'artifact' && pin.path === relPath && (pin.repo || undefined) === (repo || undefined));

  useEffect(() => {
    const node = cardRef.current;
    if (!node || typeof IntersectionObserver === 'undefined') return undefined;
    const observer = new IntersectionObserver(([entry]) => setNear(Boolean(entry?.isIntersecting)), { rootMargin: '300px' });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const link = useQuery({
    queryKey: ['chat-video-link', workspaceId, path, file.entry],
    queryFn: ({ signal }) => requestDocumentViewLink(workspaceId, relPath, signal, repo),
    enabled: near,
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

  const url = link.data ? new URL(`${API_BASE}${link.data.url}`, window.location.href).href : null;

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      void el.play().catch(() => setPlaying(false));
    } else {
      el.pause();
    }
  };

  return (
    <div
      ref={cardRef}
      data-live-video=""
      className="group w-full max-w-md overflow-hidden rounded-card border border-border bg-card text-left transition-colors hover:border-border-hover"
    >
      <div className="relative aspect-video overflow-hidden border-b border-border bg-black">
        {near && url && (
          <video
            ref={videoRef}
            src={url}
            preload="metadata"
            playsInline
            onClick={togglePlay}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onLoadedMetadata={(event) => {
              const value = event.currentTarget.duration;
              if (Number.isFinite(value) && value > 0) setDuration(value);
            }}
            className="size-full cursor-pointer object-contain"
          />
        )}
      </div>
      <div className="flex items-center gap-1 px-2.5 py-1.5 text-xs">
        <button
          type="button"
          onClick={() => onOpen(path)}
          title={path}
          className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {name}
        </button>
        {duration > 0 && (
          <span className="shrink-0 font-mono text-xs tabular-nums text-muted-foreground">
            {formatVideoTime(duration)}
          </span>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          aria-label={playing ? `Pause ${name}` : `Play ${name}`}
          onClick={togglePlay}
          className="h-6 shrink-0 gap-1 px-1.5 text-xs"
        >
          {playing ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
        </Button>
        <IconButton
          type="button"
          size="xs"
          label={pinned ? `Unpin ${name}` : `Pin ${name}`}
          aria-pressed={pinned}
          icon={<Pin className={pinned ? 'size-3.5 text-primary' : 'size-3.5'} aria-hidden="true" />}
          onClick={() => toggleArtifactPin(workspaceId, { path: relPath, repo, label: name, fileKind: 'video' })}
        />
        <IconButton
          type="button"
          size="xs"
          label={`Review ${name} beside chat`}
          icon={<Maximize2 className="size-3.5" aria-hidden="true" />}
          onClick={() => onOpen(path)}
        />
      </div>
    </div>
  );
}
