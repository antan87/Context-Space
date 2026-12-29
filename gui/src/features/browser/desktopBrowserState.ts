/**
 * Merges an incoming desktop browser state snapshot using monotonic sequence numbers so
 * late IPC replies (`getState`, `navigate`) can never overwrite newer push events (`onState`).
 */
export function mergeDesktopBrowserState(
  current: ContextSpaceDesktopBrowserState | null,
  incoming: ContextSpaceDesktopBrowserState,
): ContextSpaceDesktopBrowserState {
  if (!current || current.workspaceId !== incoming.workspaceId) {
    return incoming;
  }
  if (typeof current.seq === 'number' && typeof incoming.seq === 'number' && incoming.seq <= current.seq) {
    return current;
  }
  return incoming;
}

/**
 * Returns whether a failed `browser.navigate()` IPC result should be shown as an error banner,
 * ignoring aborted superseded loads and stale replies older than the current state sequence.
 */
export function shouldApplyNavigationError(
  current: ContextSpaceDesktopBrowserState | null,
  result: { ok: boolean; aborted?: boolean; error?: string; state?: ContextSpaceDesktopBrowserState },
): boolean {
  if (result.ok || result.aborted || !result.error) {
    return false;
  }
  if (
    current
    && result.state
    && current.workspaceId === result.state.workspaceId
    && typeof current.seq === 'number'
    && typeof result.state.seq === 'number'
    && result.state.seq < current.seq
  ) {
    return false;
  }
  return true;
}

/** Hides the loaded page from a state snapshot, keeping its history and sequence number. */
export function toStartPageState(state: ContextSpaceDesktopBrowserState): ContextSpaceDesktopBrowserState {
  return { ...state, url: '', title: '', loading: false, error: null };
}
