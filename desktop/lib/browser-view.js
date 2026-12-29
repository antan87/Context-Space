import { WebContentsView, session } from 'electron';
import {
  BROWSER_PARTITION,
  isAllowedBrowserNavigation,
  normalizeBrowserUrl,
  sanitizeBrowserBounds,
} from './browser-security.js';

const STATE_EVENT = 'browser:state';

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
  };
}

/**
 * Manages per-workspace isolated Electron WebContentsView instances rendered inside the main window.
 * No preload script is attached, nodeIntegration is disabled, contextIsolation & sandbox are enabled,
 * and every navigation / redirect / popup is checked against `isAllowedBrowserNavigation`.
 */
export function createBrowserViewController({ getMainWindow, getAssignedPort, diag = (_message) => {}, maxViews = 4 }) {
  /** @type {Map<string, { view: WebContentsView, state: ReturnType<typeof emptyState>, lastUsed: number, attached: boolean }>} */
  const views = new Map();
  let activeWorkspaceId = null;
  let permissionPolicyApplied = false;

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
    const mainWindow = getMainWindow();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send(STATE_EVENT, { ...entry.state });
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
    wc.on('did-navigate', (_e, url) => {
      entry.state.url = url;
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
        return { ok: true, state: { ...entry.state } };
      } catch (error) {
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
      const safe = sanitizeBrowserBounds(bounds);
      if (safe.width <= 0 || safe.height <= 0) {
        detachView(entry);
        return true;
      }
      if (!entry.attached) {
        mainWindow.contentView.addChildView(entry.view);
        entry.attached = true;
      }
      entry.view.setBounds(safe);
      entry.view.setVisible(true);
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
