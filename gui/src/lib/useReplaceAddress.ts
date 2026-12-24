import { useCallback } from 'react';
import { useLocation, useNavigate, type To } from 'react-router-dom';

/** The key the router gave the address the browser is at now; a typed or first address has none, and the router calls that `default`. */
function liveKey(): string {
  const state = window.history.state as { key?: unknown } | null;
  return typeof state?.key === 'string' ? state.key : 'default';
}

/**
 * Replaces the address this screen was drawn for, and does nothing once the browser is at another one.
 *
 * The address changes as soon as someone goes elsewhere, but the screen they leave stays alive until the next one is
 * drawn. If its data arrives in between, an effect that then replaces the address would take them back. Use this in an
 * effect that waits for data.
 */
export function useReplaceAddress() {
  const navigate = useNavigate();
  const { key, pathname, search, hash } = useLocation();
  const drawnFor = pathname + search + hash;
  return useCallback((to: To, state?: unknown) => {
    if (liveKey() !== key || (window.location.hash.slice(1) || '/') !== drawnFor) return;
    navigate(to, { replace: true, state });
  }, [navigate, key, drawnFor]);
}
