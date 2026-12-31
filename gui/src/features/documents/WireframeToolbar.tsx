import { useState, type FormEvent } from 'react';
import { Crosshair, Globe, Pin, RotateCw } from 'lucide-react';
import { Button, IconButton, Input } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { WireframePickedElement, WireframeViewport } from './wireframeProtocol.js';

const VIEWPORT_OPTIONS: ReadonlyArray<{ value: WireframeViewport; label: string }> = [
  { value: 'fit', label: 'Fit' },
  { value: '100%', label: '100%' },
  { value: 'desktop', label: 'Desktop' },
  { value: 'tablet', label: 'Tablet' },
  { value: 'mobile', label: 'Mobile' },
];

export interface WireframeToolbarProps {
  viewport: WireframeViewport;
  onViewportChange: (viewport: WireframeViewport) => void;
  liveReload: boolean;
  onToggleLiveReload: () => void;
  justReloaded?: boolean;
  onReload: () => void;
  canAnnotate: boolean;
  annotating: boolean;
  onToggleAnnotate: () => void;
  pickedElement: WireframePickedElement | null;
  onSubmitAnnotation: (comment: string) => void;
  onCancelAnnotation: () => void;
  onOpenInBrowser?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
}

/** Single slim toolbar for HTML wireframe review: viewports, live reload, element annotations, Browser handoff, and Pin. */
export function WireframeToolbar({
  viewport,
  onViewportChange,
  liveReload,
  onToggleLiveReload,
  justReloaded = false,
  onReload,
  canAnnotate,
  annotating,
  onToggleAnnotate,
  pickedElement,
  onSubmitAnnotation,
  onCancelAnnotation,
  onOpenInBrowser,
  pinned = false,
  onTogglePin,
}: WireframeToolbarProps) {
  const [comment, setComment] = useState('');

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = comment.trim();
    if (!trimmed) return;
    onSubmitAnnotation(trimmed);
    setComment('');
  };

  const handleCancel = () => {
    setComment('');
    onCancelAnnotation();
  };

  return (
    <div className="shrink-0">
      <div
        role="toolbar"
        aria-label="Wireframe controls"
        className="flex min-h-9 flex-wrap items-center justify-between gap-1.5 border-b border-border bg-card px-2 py-1 text-xs"
      >
        <div role="group" aria-label="Viewport size" className="flex flex-wrap items-center gap-1">
          {VIEWPORT_OPTIONS.map((opt) => {
            const active = viewport === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                onClick={() => onViewportChange(opt.value)}
                className={cn(
                  'inline-flex h-6 min-h-6 items-center rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                  active
                    ? 'border-primary/50 bg-primary/10 text-primary'
                    : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          <IconButton
            type="button"
            size="xs"
            label="Reload preview"
            icon={<RotateCw className="size-3.5" aria-hidden="true" />}
            onClick={onReload}
          />
          <button
            type="button"
            aria-pressed={liveReload}
            onClick={onToggleLiveReload}
            className={cn(
              'inline-flex h-6 min-h-6 items-center gap-1.5 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
              liveReload
                ? 'border-primary/50 bg-primary/10 text-primary'
                : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
            )}
          >
            {liveReload && (
              <span aria-hidden="true" className="size-1.5 rounded-full bg-[var(--state-done)]" />
            )}
            <span>{justReloaded ? 'Updated' : 'Live'}</span>
          </button>
          {canAnnotate && (
            <button
              type="button"
              aria-pressed={annotating}
              onClick={onToggleAnnotate}
              className={cn(
                'inline-flex h-6 min-h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                annotating
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Crosshair className="size-3.5" aria-hidden="true" />
              <span>Annotate</span>
            </button>
          )}
          {onOpenInBrowser && (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="h-6 gap-1 px-2 text-xs"
              title="Open in in-app Browser"
              onClick={onOpenInBrowser}
            >
              <Globe className="size-3.5" aria-hidden="true" />
              <span>Browser</span>
            </Button>
          )}
          {onTogglePin && (
            <button
              type="button"
              aria-pressed={pinned}
              aria-label={pinned ? 'Unpin from workspace header' : 'Pin to workspace header'}
              onClick={onTogglePin}
              className={cn(
                'inline-flex h-6 min-h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
                pinned
                  ? 'border-primary/50 bg-primary/10 text-primary'
                  : 'border-transparent text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <Pin className="size-3.5" aria-hidden="true" />
              <span>{pinned ? 'Pinned' : 'Pin'}</span>
            </button>
          )}
        </div>
      </div>

      {pickedElement && (
        <form
          onSubmit={handleSubmit}
          data-testid="wireframe-annotation-bar"
          className="flex flex-wrap items-center gap-2 border-b border-border bg-primary/10 px-2.5 py-1.5 text-xs"
        >
          <span
            title={pickedElement.selector}
            className="max-w-44 truncate rounded-sm border border-primary/40 bg-card px-1.5 py-0.5 font-mono text-xs text-primary"
          >
            {pickedElement.selector}
          </span>
          {pickedElement.text && (
            <span className="max-w-40 truncate text-muted-foreground" title={pickedElement.text}>
              “{pickedElement.text}”
            </span>
          )}
          <Input
            autoFocus
            value={comment}
            onChange={(event) => setComment(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                handleCancel();
              }
            }}
            aria-label="Annotation feedback"
            placeholder="Describe the change you want…"
            className="h-7 min-w-44 flex-1 text-xs"
          />
          <Button type="submit" size="xs" variant="default" disabled={!comment.trim()}>
            Send to chat
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={handleCancel}>
            Cancel
          </Button>
        </form>
      )}
    </div>
  );
}
