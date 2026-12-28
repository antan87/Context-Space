import { useEffect, type RefObject } from 'react';

const OVERLAY_SELECTOR =
  'dialog[open], [role="dialog"], [role="alertdialog"], [data-slot="menu-popup"], [data-slot="popover-popup"], [data-slot="sheet-popup"]:not([data-closed])';

function hasCoveringOverlay(): boolean {
  if (typeof document === 'undefined') return false;
  return Array.from(document.querySelectorAll(OVERLAY_SELECTOR)).some(
    (el) => el instanceof HTMLElement && el.isConnected && !el.closest('[inert], [hidden]') && el.getClientRects().length > 0,
  );
}

/**
 * Synchronizes the native Electron WebContentsView bounds with a DOM host element,
 * hiding the native surface automatically whenever an overlay/dialog/menu is open.
 */
export function useDesktopBrowserBounds({
  workspaceId,
  hostRef,
  active,
  hasUrl,
  enabled,
}: {
  workspaceId: string;
  hostRef: RefObject<HTMLDivElement | null>;
  active: boolean;
  hasUrl: boolean;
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
          void bridge.setBounds(workspaceId, { x: 0, y: 0, width: 0, height: 0 }, false);
          return;
        }
        const rect = node.getBoundingClientRect();
        const visible = rect.width > 1 && rect.height > 1;
        void bridge.setBounds(
          workspaceId,
          {
            x: Math.max(0, Math.round(rect.left)),
            y: Math.max(0, Math.round(rect.top)),
            width: Math.max(0, Math.round(rect.width)),
            height: Math.max(0, Math.round(rect.height)),
          },
          visible,
        );
      });
    };

    sync();

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(sync) : null;
    if (resizeObserver && hostRef.current) resizeObserver.observe(hostRef.current);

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
      void bridge.setBounds(workspaceId, { x: 0, y: 0, width: 0, height: 0 }, false);
    };
  }, [workspaceId, hostRef, active, hasUrl, enabled]);
}
