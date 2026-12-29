import { useEffect, type RefObject } from 'react';

const OVERLAY_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [data-slot="menu-popup"], [data-slot="popover-popup"], [data-slot="sheet-popup"]:not([data-closed])';

export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Intersects the host element rectangle against the window viewport and every clipping ancestor
 * (rounding strictly inward) so the native Electron WebContentsView cannot paint or intercept
 * clicks outside the Browser panel.
 */
export function computeDesktopBrowserBounds({
  hostRect,
  clipRects,
  windowSize,
  viewportWidth,
}: {
  hostRect: RectLike;
  clipRects: readonly RectLike[];
  windowSize: { width: number; height: number };
  viewportWidth?: number | null;
}): { bounds: ContextSpaceDesktopBrowserBounds; visible: boolean } {
  let left = 0;
  let top = 0;
  let right = Math.max(0, windowSize.width);
  let bottom = Math.max(0, windowSize.height);

  for (const clip of clipRects) {
    left = Math.max(left, clip.left);
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
  }

  left = Math.max(left, hostRect.left);
  top = Math.max(top, hostRect.top);
  right = Math.min(right, hostRect.right);
  bottom = Math.min(bottom, hostRect.bottom);

  const x = Math.max(0, Math.ceil(left));
  const y = Math.max(0, Math.ceil(top));
  const rightPx = Math.floor(right);
  const bottomPx = Math.floor(bottom);
  const rawWidth = Math.max(0, rightPx - x);
  const rawHeight = Math.max(0, bottomPx - y);
  const width = rawHeight === 0 ? 0 : rawWidth;
  const height = rawWidth === 0 ? 0 : rawHeight;

  return {
    bounds: {
      x,
      y,
      width,
      height,
      viewportWidth: viewportWidth ?? null,
    },
    visible: width > 1 && height > 1,
  };
}

function toClientRect(el: HTMLElement): RectLike {
  const rect = el.getBoundingClientRect();
  const left = rect.left + el.clientLeft;
  const top = rect.top + el.clientTop;
  return {
    left,
    top,
    right: left + el.clientWidth,
    bottom: top + el.clientHeight,
  };
}

function isClippingOverflow(value: string): boolean {
  return value === 'hidden' || value === 'clip' || value === 'auto' || value === 'scroll';
}

function collectClipRects(host: HTMLElement, stage: HTMLElement | null): RectLike[] {
  const rects: RectLike[] = [];
  if (stage && stage.isConnected) {
    rects.push(toClientRect(stage));
  }
  let current = host.parentElement;
  while (current && current !== document.documentElement) {
    if (current !== stage) {
      const style = getComputedStyle(current);
      if (
        isClippingOverflow(style.overflowX)
        || isClippingOverflow(style.overflowY)
        || style.overflow.split(/\s+/).some(isClippingOverflow)
      ) {
        rects.push(toClientRect(current));
      }
    }
    current = current.parentElement;
  }
  return rects;
}

function hasCoveringOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some(
    (el) => el instanceof HTMLElement && el.isConnected && !el.closest('[inert], [hidden]') && el.getClientRects().length > 0,
  );
}

const HIDDEN_BOUNDS: ContextSpaceDesktopBrowserBounds = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  viewportWidth: null,
};

/**
 * Synchronizes the native Electron WebContentsView bounds with a DOM host element,
 * strictly clipped to its visible stage and hiding automatically whenever an overlay/dialog/menu is open.
 */
export function useDesktopBrowserBounds({
  workspaceId,
  hostRef,
  stageRef,
  active,
  hasUrl,
  viewportWidth,
  enabled,
}: {
  workspaceId: string;
  hostRef: RefObject<HTMLDivElement | null>;
  stageRef?: RefObject<HTMLDivElement | null>;
  active: boolean;
  hasUrl: boolean;
  viewportWidth?: number | null;
  enabled: boolean;
}): void {
  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.contextspaceBridge?.browser : undefined;
    if (!enabled || !bridge) return undefined;

    let frame = 0;
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const node = hostRef.current;
        if (!active || !hasUrl || !node || hasCoveringOverlay()) {
          void bridge.setBounds(workspaceId, HIDDEN_BOUNDS, false);
          return;
        }
        const hostRect = node.getBoundingClientRect();
        const clipRects = collectClipRects(node, stageRef?.current ?? null);
        const { bounds, visible } = computeDesktopBrowserBounds({
          hostRect,
          clipRects,
          windowSize: { width: window.innerWidth, height: window.innerHeight },
          viewportWidth,
        });
        void bridge.setBounds(workspaceId, bounds, visible);
      });
    };

    sync();

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    if (resizeObserver) {
      if (hostRef.current) resizeObserver.observe(hostRef.current);
      if (stageRef?.current) resizeObserver.observe(stageRef.current);
    }

    const mutationObserver = typeof MutationObserver !== 'undefined' && typeof document !== 'undefined'
      ? new MutationObserver(sync)
      : null;
    if (mutationObserver) {
      mutationObserver.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['open', 'data-closed', 'hidden', 'inert'],
      });
    }

    window.addEventListener('resize', sync);
    window.addEventListener('scroll', sync, true);

    return () => {
      cancelAnimationFrame(frame);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
      window.removeEventListener('resize', sync);
      window.removeEventListener('scroll', sync, true);
      void bridge.setBounds(workspaceId, HIDDEN_BOUNDS, false);
    };
  }, [workspaceId, hostRef, stageRef, active, hasUrl, viewportWidth, enabled]);
}
