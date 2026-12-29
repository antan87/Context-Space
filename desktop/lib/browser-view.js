import {
  BROWSER_PARTITION,
  clampBoundsToWindow,
  computeViewportZoomFactor,
  isAllowedBrowserNavigation,
  normalizeBrowserUrl,
  sanitizeBrowserBounds,
  sanitizeViewportWidth,
} from './browser-security.js';

const STATE_EVENT = 'browser:state';

/** Rounds inward, so that the page never covers what is beside it. */
function scaleBounds(bounds, zoom) {
  if (zoom === 1 || !bounds || typeof bounds !== 'object') return bounds;
  const x = Math.ceil(bounds.x * zoom);
  const y = Math.ceil(bounds.y * zoom);
  return { ...bounds, x, y, width: Math.floor((bounds.x + bounds.width) * zoom) - x, height: Math.floor((bounds.y + bounds.height) * zoom) - y };
}

function emptyState(workspaceId) {
  return {
    workspaceId,
    url: '',
    title: '',
    canGoBack: false,
    canGoForward: false,
    loading: false,
    devToolsOpen: false,
    error: null,
    seq: 0,
  };
}

function isAbortedLoadError(error) {
  return Boolean(error && typeof error === 'object' && (error.errno === -3 || error.code === 'ERR_ABORTED'));
}

/**
 * Manages per-workspace isolated Electron WebContentsView instances rendered inside the main window.
 * No preload script is attached, nodeIntegration is disabled, contextIsolation & sandbox are enabled,
 * and every navigation / redirect / popup is checked against `isAllowedBrowserNavigation`.
 *
 * @param {{
 *   WebContentsView: typeof import('electron').WebContentsView,
 *   session: typeof import('electron').session,
 *   getMainWindow: () => import('electron').BrowserWindow | undefined,
 *   getAssignedPort: () => number,
 *   diag?: (message: string) => void,
 *   maxViews?: number,
 * }} options
 */
export function createBrowserViewController({ WebContentsView, session, getMainWindow, getAssignedPort, diag = (_message) => {}, maxViews = 4 }) {
  /** @type {Map<string, { view: import('electron').WebContentsView, state: ReturnType<typeof emptyState>, lastUsed: number, attached: boolean, viewportWidth: number | null, lastBounds: { x: number, y: number, width: number, height: number } | null, lastZoom: number, appZoom: number }>} */
  const views = new Map();
  let activeWorkspaceId = null;
  let permissionPolicyApplied = false;
  let nextStateSeq = 0;

  function ensurePartitionPolicy() {
    if (permissionPolicyApplied) return;
    permissionPolicyApplied = true;
    try {
      const browserSession = session.fromPartition(BROWSER_PARTITION);
      browserSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    } catch (error) {
      diag(`[browser] could not configure partition policy: ${error.message}`);
    }
  }

  function emit(workspaceId, entry) {
    entry.state.seq = ++nextStateSeq;
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(STATE_EVENT, { ...entry.state });
    }
  }

  /** How far the person zoomed the app itself, with Ctrl + and -. */
  function appZoomOf(mainWindow) {
    const zoom = mainWindow.webContents.getZoomFactor?.();
    return typeof zoom === 'number' && Number.isFinite(zoom) && zoom > 0 ? zoom : 1;
  }

  function syncViewportZoom(entry, force = false) {
    const wc = entry.view.webContents;
    if (!wc || wc.isDestroyed() || typeof wc.setZoomFactor !== 'function') return;
    // The page zooms along with the app around it, so that a fixed viewport is as many pixels wide for the page as it says.
    const targetZoom = computeViewportZoomFactor((entry.lastBounds?.width ?? 0) / entry.appZoom, entry.viewportWidth) * entry.appZoom;
    if (force || entry.lastZoom !== targetZoom) {
      entry.lastZoom = targetZoom;
      wc.setZoomFactor(targetZoom);
    }
  }

  function refreshHistory(entry) {
    const wc = entry.view.webContents;
    if (wc.isDestroyed()) return;
    const nav = wc.navigationHistory;
    if (nav && typeof nav.canGoBack === 'function' && typeof nav.canGoForward === 'function') {
      entry.state.canGoBack = nav.canGoBack();
      entry.state.canGoForward = nav.canGoForward();
    } else {
      entry.state.canGoBack = wc.canGoBack();
      entry.state.canGoForward = wc.canGoForward();
    }
  }

  function detachView(entry) {
    const mainWindow = getMainWindow();
    if (!entry.attached) return;
    entry.attached = false;
    try {
      entry.view.setVisible(false);
    } catch { /* ignore */ }
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.contentView.removeChildView(entry.view);
      }
    } catch { /* ignore */ }
  }

  function destroyEntry(workspaceId) {
    const entry = views.get(workspaceId);
    if (!entry) return;
    views.delete(workspaceId);
    if (activeWorkspaceId === workspaceId) activeWorkspaceId = null;
    detachView(entry);
    try {
      if (!entry.view.webContents.isDestroyed()) {
        entry.view.webContents.close({ waitForBeforeUnload: false });
      }
    } catch { /* ignore */ }
  }

  function evictIfNeeded(keepWorkspaceId) {
    while (views.size > maxViews) {
      let oldestId = null;
      let oldestAt = Infinity;
      for (const [id, entry] of views) {
        if (id === keepWorkspaceId || id === activeWorkspaceId) continue;
        if (entry.lastUsed < oldestAt) {
          oldestAt = entry.lastUsed;
          oldestId = id;
        }
      }
      if (!oldestId) break;
      destroyEntry(oldestId);
    }
  }

  function ensureEntry(workspaceId) {
    let entry = views.get(workspaceId);
    if (entry && !entry.view.webContents.isDestroyed()) {
      entry.lastUsed = Date.now();
      return entry;
    }
    if (entry) destroyEntry(workspaceId);

    ensurePartitionPolicy();
    const view = new WebContentsView({
      webPreferences: {
        partition: BROWSER_PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
      },
    });
    entry = {
      view,
      state: emptyState(workspaceId),
      lastUsed: Date.now(),
      attached: false,
      viewportWidth: null,
      lastBounds: null,
      lastZoom: 1,
      appZoom: 1,
    };
    views.set(workspaceId, entry);
    evictIfNeeded(workspaceId);

    const wc = view.webContents;
    const guardUrl = (event, url) => {
      if (isAllowedBrowserNavigation(url, getAssignedPort())) return;
      event.preventDefault();
      entry.state.error = 'Navigation blocked by ContextSpace browser security policy.';
      emit(workspaceId, entry);
    };
    wc.on('will-navigate', guardUrl);
    wc.on('will-redirect', guardUrl);
    wc.setWindowOpenHandler(({ url }) => {
      if (isAllowedBrowserNavigation(url, getAssignedPort())) {
        void wc.loadURL(url).catch((error) => {
          entry.state.error = error.message;
          emit(workspaceId, entry);
        });
      } else {
        entry.state.error = 'Popup blocked by ContextSpace browser security policy.';
        emit(workspaceId, entry);
      }
      return { action: 'deny' };
    });

    wc.on('did-start-loading', () => {
      entry.state.loading = true;
      entry.state.error = null;
      refreshHistory(entry);
      emit(workspaceId, entry);
    });
    wc.on('did-stop-loading', () => {
      entry.state.loading = false;
      entry.state.url = wc.getURL();
      entry.state.title = wc.getTitle();
      refreshHistory(entry);
      emit(workspaceId, entry);
    });
    wc.on('dom-ready', () => {
      syncViewportZoom(entry, true);
    });
    wc.on('did-finish-load', () => {
      syncViewportZoom(entry, true);
    });
    wc.on('did-navigate', (_e, url) => {
      entry.state.url = url;
      syncViewportZoom(entry, true);
      refreshHistory(entry);
      emit(workspaceId, entry);
    });
    wc.on('did-navigate-in-page', (_e, url) => {
      entry.state.url = url;
      refreshHistory(entry);
      emit(workspaceId, entry);
    });
    wc.on('page-title-updated', (_e, title) => {
      entry.state.title = title;
      emit(workspaceId, entry);
    });
    wc.on('did-fail-load', (_e, errorCode, errorDescription, _validatedUrl, isMainFrame) => {
      if (!isMainFrame || errorCode === -3) return;
      entry.state.loading = false;
      entry.state.error = errorDescription || `Load failed (${errorCode}).`;
      emit(workspaceId, entry);
    });
    wc.on('devtools-opened', () => {
      entry.state.devToolsOpen = true;
      emit(workspaceId, entry);
    });
    wc.on('devtools-closed', () => {
      entry.state.devToolsOpen = false;
      emit(workspaceId, entry);
    });

    return entry;
  }

  return {
    async navigate(workspaceId, rawUrl) {
      if (typeof workspaceId !== 'string' || !workspaceId) {
        return { ok: false, error: 'Missing workspace ID.' };
      }
      const normalized = normalizeBrowserUrl(rawUrl, getAssignedPort());
      if (!normalized) {
        return { ok: false, error: 'URL is invalid or blocked by security policy.' };
      }
      const entry = ensureEntry(workspaceId);
      entry.state.error = null;
      entry.state.url = normalized;
      emit(workspaceId, entry);
      try {
        await entry.view.webContents.loadURL(normalized);
        const wc = entry.view.webContents;
        if (!wc.isDestroyed() && typeof wc.isLoading === 'function' && !wc.isLoading() && entry.state.loading) {
          entry.state.loading = false;
          entry.state.url = wc.getURL();
          entry.state.title = wc.getTitle();
          refreshHistory(entry);
          emit(workspaceId, entry);
        }
        return { ok: true, state: { ...entry.state } };
      } catch (error) {
        if (isAbortedLoadError(error)) {
          return { ok: true, aborted: true, state: { ...entry.state } };
        }
        entry.state.loading = false;
        entry.state.error = error instanceof Error ? error.message : String(error);
        emit(workspaceId, entry);
        return { ok: false, error: entry.state.error, state: { ...entry.state } };
      }
    },

    setBounds(workspaceId, bounds, visible) {
      const mainWindow = getMainWindow();
      if (!mainWindow || mainWindow.isDestroyed()) return false;
      const entry = views.get(workspaceId);
      if (!visible || !entry || entry.view.webContents.isDestroyed()) {
        if (entry) detachView(entry);
        if (activeWorkspaceId === workspaceId) activeWorkspaceId = null;
        return true;
      }
      for (const [otherId, other] of views) {
        if (otherId !== workspaceId) detachView(other);
      }
      // The app measures in its own zoomed pixels, but a native view is placed in the window's pixels.
      entry.appZoom = appZoomOf(mainWindow);
      const safe = sanitizeBrowserBounds(scaleBounds(bounds, entry.appZoom));
      const contentSize = typeof mainWindow.getContentSize === 'function' ? mainWindow.getContentSize() : null;
      const clamped = clampBoundsToWindow(safe, contentSize);
      entry.viewportWidth = sanitizeViewportWidth(bounds?.viewportWidth);
      entry.lastBounds = clamped;
      if (clamped.width <= 0 || clamped.height <= 0) {
        detachView(entry);
        return true;
      }
      if (!entry.attached) {
        mainWindow.contentView.addChildView(entry.view);
        entry.attached = true;
      }
      entry.view.setBounds(clamped);
      entry.view.setVisible(true);
      syncViewportZoom(entry, false);
      entry.lastUsed = Date.now();
      activeWorkspaceId = workspaceId;
      return true;
    },

    goBack(workspaceId) {
      const entry = views.get(workspaceId);
      const wc = entry?.view.webContents;
      if (!entry || !wc || wc.isDestroyed()) return false;
      if (wc.navigationHistory?.canGoBack?.() ?? wc.canGoBack()) {
        if (wc.navigationHistory?.goBack) wc.navigationHistory.goBack();
        else wc.goBack();
      }
      return true;
    },

    goForward(workspaceId) {
      const entry = views.get(workspaceId);
      const wc = entry?.view.webContents;
      if (!entry || !wc || wc.isDestroyed()) return false;
      if (wc.navigationHistory?.canGoForward?.() ?? wc.canGoForward()) {
        if (wc.navigationHistory?.goForward) wc.navigationHistory.goForward();
        else wc.goForward();
      }
      return true;
    },

    reload(workspaceId) {
      const entry = views.get(workspaceId);
      if (!entry || entry.view.webContents.isDestroyed()) return false;
      entry.view.webContents.reload();
      return true;
    },

    stop(workspaceId) {
      const entry = views.get(workspaceId);
      if (!entry || entry.view.webContents.isDestroyed()) return false;
      entry.view.webContents.stop();
      return true;
    },

    toggleDevTools(workspaceId) {
      const entry = views.get(workspaceId);
      const wc = entry?.view.webContents;
      if (!entry || !wc || wc.isDestroyed()) return false;
      if (wc.isDevToolsOpened()) wc.closeDevTools();
      else wc.openDevTools({ mode: 'detach' });
      return true;
    },

    getState(workspaceId) {
      const entry = views.get(workspaceId);
      return entry ? { ...entry.state } : emptyState(workspaceId);
    },

    destroy(workspaceId) {
      destroyEntry(workspaceId);
      return true;
    },

    destroyAll() {
      for (const id of [...views.keys()]) destroyEntry(id);
    },
  };
}
