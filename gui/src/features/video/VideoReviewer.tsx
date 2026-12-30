import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  Pause,
  Play,
  Repeat,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { Button, IconButton, Input, Spinner } from '../../design/index.js';
import { API_BASE } from '../../lib/apiBase.js';
import { cn } from '../../lib/utils.js';
import { requestDocumentViewLink } from '../../lib/requests/documentLinks.js';
import { addVideoNote, removeVideoNote, useVideoNotes, videoNoteKey } from './videoNotesStore.js';
import { clampVideoTime, formatVideoCommentForChat, formatVideoTime, stepVideoFrame } from './videoTime.js';

const LINK_STALE_MS = 23 * 60 * 60_000;
const PLAYBACK_RATES = [0.5, 1, 1.5, 2] as const;

export interface VideoReviewerProps {
  workspaceId: string;
  path: string;
  repo?: string;
  onViewUrlReady?: (url: string) => void;
  onAskInCLI?: (message: string) => void;
}

/**
 * Video player and timestamp reviewer rendered inside the existing reader chrome
 * (no extra stacked header above the stage). Streams over `/view/<token>/...` for byte-range seeking.
 */
export function VideoReviewer({
  workspaceId,
  path,
  repo,
  onViewUrlReady,
  onAskInCLI,
}: VideoReviewerProps) {
  const noteKey = videoNoteKey(workspaceId, path, repo);
  const notes = useVideoNotes(noteKey);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const commentInputRef = useRef<HTMLInputElement | null>(null);
  const readyRef = useRef(onViewUrlReady);

  useEffect(() => {
    readyRef.current = onViewUrlReady;
  });

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState<number>(1);
  const [loop, setLoop] = useState(false);
  const [muted, setMuted] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [commentOpen, setCommentOpen] = useState(false);
  const [commentText, setCommentText] = useState('');
  const [commentAtTime, setCommentAtTime] = useState(0);
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null);

  const linkQuery = useQuery({
    queryKey: ['video-view-link', workspaceId, repo ?? '', path],
    queryFn: ({ signal }) => requestDocumentViewLink(workspaceId, path, signal, repo),
    staleTime: LINK_STALE_MS,
    refetchInterval: LINK_STALE_MS,
    refetchOnWindowFocus: false,
    retry: 1,
  });

  const viewUrl = linkQuery.data
    ? new URL(`${API_BASE}${linkQuery.data.url}`, window.location.href).href
    : null;

  useEffect(() => {
    if (viewUrl) readyRef.current?.(viewUrl);
  }, [viewUrl]);

  useEffect(() => {
    const el = videoRef.current;
    if (el) el.playbackRate = playbackRate;
  }, [playbackRate, viewUrl]);

  useEffect(() => {
    if (commentOpen) commentInputRef.current?.focus();
  }, [commentOpen]);

  const scrubberMax = duration > 0 ? duration : Math.max(currentTime, 1);
  const citePath = repo ? `${repo}/${path}` : path;

  const seekTo = (nextSeconds: number, noteId?: string) => {
    const clamped = clampVideoTime(nextSeconds, duration);
    const el = videoRef.current;
    if (el) {
      try {
        el.currentTime = clamped;
      } catch {
        // Ignore seek errors before metadata is loaded.
      }
    }
    setCurrentTime(clamped);
    if (noteId !== undefined) setActiveNoteId(noteId);
  };

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) {
      void el.play().catch(() => {
        setPlaying(false);
      });
    } else {
      el.pause();
    }
  };

  const stepFrames = (delta: number) => {
    const el = videoRef.current;
    if (el && !el.paused) el.pause();
    const base = el ? (Number.isFinite(el.currentTime) ? el.currentTime : currentTime) : currentTime;
    const next = stepVideoFrame(base, delta, duration);
    seekTo(next);
  };

  const openComment = () => {
    const el = videoRef.current;
    if (el && !el.paused) el.pause();
    const captured = el && Number.isFinite(el.currentTime) ? el.currentTime : currentTime;
    setCommentAtTime(captured);
    setCommentOpen(true);
  };

  const closeComment = () => {
    setCommentOpen(false);
    setCommentText('');
  };

  const submitComment = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = commentText.trim();
    if (!trimmed) return;
    const saved = addVideoNote(noteKey, commentAtTime, trimmed);
    if (saved) setActiveNoteId(saved.id);
    onAskInCLI?.(formatVideoCommentForChat(citePath, commentAtTime, trimmed));
    closeComment();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (target && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (event.key === ' ') {
      event.preventDefault();
      togglePlay();
    } else if (event.key === ',') {
      event.preventDefault();
      stepFrames(-1);
    } else if (event.key === '.') {
      event.preventDefault();
      stepFrames(1);
    }
  };

  const syncDuration = (el: HTMLVideoElement) => {
    if (Number.isFinite(el.duration) && el.duration > 0) {
      setDuration(el.duration);
    }
  };

  return (
    <div
      data-video-reviewer=""
      tabIndex={-1}
      onKeyDown={handleKeyDown}
      className="flex h-full min-h-0 flex-col gap-2.5 overflow-y-auto p-3 outline-none"
    >
      {commentOpen && (
        <form
          onSubmit={submitComment}
          data-video-comment-form=""
          className="flex shrink-0 flex-wrap items-center gap-2 rounded-card border border-border bg-card p-2"
        >
          <span className="shrink-0 rounded-full border border-[var(--state-needs)] bg-[var(--state-needs)]/15 px-2 py-0.5 font-mono text-xs tabular-nums text-[var(--state-needs)]">
            @ {formatVideoTime(commentAtTime)}
          </span>
          <Input
            ref={commentInputRef}
            aria-label="Timestamp comment"
            value={commentText}
            onChange={(event) => setCommentText(event.target.value)}
            placeholder="Add timestamp feedback for Chat…"
            className="h-7 min-w-44 flex-1 text-xs"
          />
          <Button
            type="submit"
            size="xs"
            variant="default"
            disabled={!commentText.trim()}
            className="h-7 px-2.5 text-xs"
          >
            Send to chat
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={closeComment}
            className="h-7 px-2 text-xs"
          >
            Cancel
          </Button>
        </form>
      )}

      <div className="relative flex min-h-48 flex-1 items-center justify-center overflow-hidden rounded-card border border-border bg-black">
        {linkQuery.isPending && (
          <div role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner aria-hidden="true" className="size-4" />
            <span>Loading video…</span>
          </div>
        )}
        {(linkQuery.isError || mediaError) && !linkQuery.isPending && (
          <div role="alert" className="flex flex-col items-center gap-2 px-4 text-center text-xs text-muted-foreground">
            <span>
              {mediaError
                ?? (linkQuery.error instanceof Error ? linkQuery.error.message : 'Unable to load video.')}
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              className="text-xs"
              onClick={() => {
                setMediaError(null);
                void linkQuery.refetch();
              }}
            >
              Retry
            </Button>
          </div>
        )}
        {viewUrl && !mediaError && (
          <video
            ref={videoRef}
            src={viewUrl}
            preload="metadata"
            playsInline
            loop={loop}
            muted={muted}
            onClick={togglePlay}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
            onLoadedMetadata={(event) => {
              const el = event.currentTarget;
              syncDuration(el);
              if (el.videoWidth > 0 && el.videoHeight > 0) {
                setDimensions({ width: el.videoWidth, height: el.videoHeight });
              }
              el.playbackRate = playbackRate;
            }}
            onDurationChange={(event) => syncDuration(event.currentTarget)}
            onTimeUpdate={(event) => {
              const el = event.currentTarget;
              if (Number.isFinite(el.currentTime)) setCurrentTime(el.currentTime);
              syncDuration(el);
            }}
            onError={() => setMediaError('Browser could not decode this video.')}
            className="max-h-full max-w-full cursor-pointer object-contain"
          />
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-2 rounded-card border border-border bg-card p-2.5">
        <input
          type="range"
          aria-label="Video timeline"
          min={0}
          max={scrubberMax}
          step={0.1}
          value={Math.min(currentTime, scrubberMax)}
          onChange={(event) => seekTo(Number(event.target.value))}
          className="h-2 w-full cursor-pointer accent-primary"
        />

        {notes.length > 0 && (
          <div aria-label="Timestamp pins" className="flex flex-wrap items-center gap-1.5">
            {notes.map((note) => {
              const active = activeNoteId === note.id || Math.abs(currentTime - note.time) < 0.2;
              return (
                <button
                  key={note.id}
                  type="button"
                  title={note.text}
                  onClick={() => seekTo(note.time, note.id)}
                  className={cn(
                    'inline-flex h-6 cursor-pointer items-center rounded-full border px-2 font-mono text-xs tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                    active
                      ? 'border-primary bg-primary text-primary-foreground'
                      : 'border-[var(--state-needs)] bg-[var(--state-needs)]/15 text-[var(--state-needs)] hover:bg-[var(--state-needs)]/25',
                  )}
                >
                  {formatVideoTime(note.time)}
                </button>
              );
            })}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            aria-label={playing ? 'Pause' : 'Play'}
            onClick={togglePlay}
            className="h-7 gap-1 px-2 text-xs"
          >
            {playing ? <Pause className="size-3.5" aria-hidden="true" /> : <Play className="size-3.5" aria-hidden="true" />}
            <span>{playing ? 'Pause' : 'Play'}</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Step back 1 frame"
            title="Step back 1 frame (,)"
            onClick={() => stepFrames(-1)}
            className="h-7 gap-0.5 px-1.5 font-mono text-xs"
          >
            <ChevronLeft className="size-3.5" aria-hidden="true" />
            <span>-1f</span>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="Step forward 1 frame"
            title="Step forward 1 frame (.)"
            onClick={() => stepFrames(1)}
            className="h-7 gap-0.5 px-1.5 font-mono text-xs"
          >
            <span>+1f</span>
            <ChevronRight className="size-3.5" aria-hidden="true" />
          </Button>
          <Button
            type="button"
            size="xs"
            variant={loop ? 'secondary' : 'ghost'}
            aria-pressed={loop}
            aria-label="Loop video"
            title="Loop video"
            onClick={() => setLoop((prev) => !prev)}
            className="h-7 gap-1 px-2 text-xs"
          >
            <Repeat className="size-3.5" aria-hidden="true" />
            <span>Loop</span>
          </Button>
          <select
            aria-label="Playback speed"
            value={playbackRate}
            onChange={(event) => setPlaybackRate(Number(event.target.value))}
            className="h-7 cursor-pointer rounded-md border border-border bg-background pl-1.5 pr-3 text-xs text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {PLAYBACK_RATES.map((rate) => (
              <option key={rate} value={rate}>
                {rate}×
              </option>
            ))}
          </select>
          <IconButton
            type="button"
            size="xs"
            label={muted ? 'Unmute' : 'Mute'}
            aria-pressed={muted}
            icon={muted ? <VolumeX className="size-3.5" aria-hidden="true" /> : <Volume2 className="size-3.5" aria-hidden="true" />}
            onClick={() => setMuted((prev) => !prev)}
            className="size-7"
          />
          <span
            data-video-timecode=""
            className="px-1 font-mono text-xs tabular-nums text-muted-foreground"
          >
            {formatVideoTime(currentTime)} / {duration > 0 ? formatVideoTime(duration) : '--:--.-'}
          </span>
          {dimensions && (
            <span className="rounded-md border border-border bg-muted px-1.5 py-0.5 font-mono text-xs tabular-nums text-muted-foreground">
              {dimensions.width}×{dimensions.height}
            </span>
          )}
          {onAskInCLI && (
            <Button
              type="button"
              size="xs"
              variant="default"
              onClick={openComment}
              className="ml-auto h-7 gap-1 px-2.5 text-xs"
            >
              <MessageSquarePlus className="size-3.5" aria-hidden="true" />
              <span>Comment at {formatVideoTime(currentTime)}</span>
            </Button>
          )}
        </div>
      </div>

      {notes.length > 0 && (
        <ul aria-label="Timestamp notes" className="shrink-0 space-y-1">
          {notes.map((note) => (
            <li
              key={note.id}
              className="group flex items-center gap-1 rounded-md border border-border bg-card px-1.5 py-1 text-xs transition-colors hover:border-border-hover"
            >
              <button
                type="button"
                onClick={() => seekTo(note.time, note.id)}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-sm px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="shrink-0 rounded-full border border-[var(--state-needs)] bg-[var(--state-needs)]/15 px-1.5 font-mono text-xs tabular-nums text-[var(--state-needs)]">
                  {formatVideoTime(note.time)}
                </span>
                <span className="min-w-0 truncate text-foreground">{note.text}</span>
              </button>
              <IconButton
                type="button"
                size="xs"
                label={`Remove note at ${formatVideoTime(note.time)}`}
                icon={<X className="size-3.5" aria-hidden="true" />}
                onClick={() => removeVideoNote(noteKey, note.id)}
                className="size-6 shrink-0 text-muted-foreground opacity-70 hover:text-foreground hover:opacity-100"
              />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
