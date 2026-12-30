import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Home,
  MessageSquarePlus,
  Pin,
  RotateCw,
  Square,
  Terminal,
} from 'lucide-react';
import { Button, IconButton, Input } from '../../design/index.js';
import { cn } from '../../lib/utils.js';
import type { BrowserViewport } from '../../lib/places/browserUrl.js';

const VIEWPORTS: ReadonlyArray<{ value: BrowserViewport; label: string }> = [
  { value: 'fill', label: 'Fill' },
  { value: 'desktop', label: '1280' },
  { value: 'tablet', label: '768' },
  { value: 'mobile', label: '390' },
];

export interface BrowserToolbarProps {
  currentUrl: string;
  canGoBack: boolean;
  canGoForward: boolean;
  loading: boolean;
  viewport: BrowserViewport;
  onViewportChange: (viewport: BrowserViewport) => void;
  onNavigate: (rawInput: string) => void;
  onBack: () => void;
  onForward: () => void;
  onReload: () => void;
  onStop: () => void;
  onHome: () => void;
  isDesktop: boolean;
  devToolsOpen?: boolean;
  onToggleDevTools?: () => void;
  onSendToChat?: () => void;
  pinned?: boolean;
  onTogglePin?: () => void;
  panelActions?: ReactNode;
}

/** Single slim merged toolbar for the in-app Browser panel. */
export function BrowserToolbar({
  currentUrl,
  canGoBack,
  canGoForward,
  loading,
  viewport,
  onViewportChange,
  onNavigate,
  onBack,
  onForward,
  onReload,
  onStop,
  onHome,
  isDesktop,
  devToolsOpen = false,
  onToggleDevTools,
  onSendToChat,
  pinned = false,
  onTogglePin,
  panelActions,
}: BrowserToolbarProps) {
  const [address, setAddress] = useState(currentUrl);

  useEffect(() => {
    setAddress(currentUrl);
  }, [currentUrl]);

  const handleSubmit = (event: FormEvent) => {
    event.preventDefault();
    if (!address.trim()) return;
    onNavigate(address);
  };

  return (
    <div
      role="toolbar"
      aria-label="Browser controls"
      className="flex min-h-10 shrink-0 flex-wrap items-center gap-1 border-b border-border bg-card px-2 py-1 text-xs"
    >
      <div className="flex shrink-0 items-center gap-0.5">
        <IconButton
          type="button"
          size="xs"
          label="Back"
          disabled={!canGoBack}
          icon={<ArrowLeft className="size-3.5" aria-hidden="true" />}
          onClick={onBack}
        />
        <IconButton
          type="button"
          size="xs"
          label="Forward"
          disabled={!canGoForward}
          icon={<ArrowRight className="size-3.5" aria-hidden="true" />}
          onClick={onForward}
        />
        {loading ? (
          <IconButton
            type="button"
            size="xs"
            label="Stop loading"
            icon={<Square className="size-3" aria-hidden="true" />}
            onClick={onStop}
          />
        ) : (
          <IconButton
            type="button"
            size="xs"
            label="Reload"
            disabled={!currentUrl}
            icon={<RotateCw className="size-3.5" aria-hidden="true" />}
            onClick={onReload}
          />
        )}
        <IconButton
          type="button"
          size="xs"
          label="Start page"
          icon={<Home className="size-3.5" aria-hidden="true" />}
          onClick={onHome}
        />
      </div>

      <form onSubmit={handleSubmit} className="flex min-w-44 flex-1 items-center gap-1">
        <Input
          value={address}
          onChange={(event) => setAddress(event.target.value)}
          aria-label="Address"
          placeholder="URL or port (e.g. 5173)"
          autoCorrect="off"
          autoCapitalize="none"
          spellCheck={false}
          className="h-7 min-w-0 flex-1 font-mono text-xs"
        />
        <Button type="submit" size="xs" variant="outline" className="h-7 shrink-0 px-2 text-xs">
          Go
        </Button>
      </form>

      <div role="group" aria-label="Browser viewport" className="hidden shrink-0 items-center gap-0.5 sm:flex">
        {VIEWPORTS.map((opt) => {
          const active = viewport === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              aria-pressed={active}
              onClick={() => onViewportChange(opt.value)}
              className={cn(
                'inline-flex h-6 min-h-6 items-center rounded-md border px-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-ring',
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

      <div className="flex shrink-0 items-center gap-0.5">
        {onTogglePin && currentUrl && (
          <IconButton
            type="button"
            size="xs"
            label={pinned ? 'Unpin from workspace header' : 'Pin to workspace header'}
            aria-pressed={pinned}
            icon={<Pin className={cn('size-3.5', pinned && 'text-primary')} aria-hidden="true" />}
            onClick={onTogglePin}
          />
        )}
        {isDesktop && onToggleDevTools && currentUrl && (
          <IconButton
            type="button"
            size="xs"
            label={devToolsOpen ? 'Close DevTools' : 'Open DevTools'}
            aria-pressed={devToolsOpen}
            icon={<Terminal className={cn('size-3.5', devToolsOpen && 'text-primary')} aria-hidden="true" />}
            onClick={onToggleDevTools}
          />
        )}
        {onSendToChat && currentUrl && (
          <IconButton
            type="button"
            size="xs"
            label="Send current URL to chat"
            icon={<MessageSquarePlus className="size-3.5" aria-hidden="true" />}
            onClick={onSendToChat}
          />
        )}
        {currentUrl && (
          <a
            href={currentUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="Open in external browser"
            title="Open in external browser"
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </a>
        )}
        {panelActions}
      </div>
    </div>
  );
}
