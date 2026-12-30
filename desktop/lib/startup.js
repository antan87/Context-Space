const READY_PORT_PATTERN = /(?:CONTEXTSPACE|NEXUSFLOW)_READY_PORT=(\d+)/;

/**
 * Parse a backend stdout line for the ready-port announcement.
 * @param {string} line
 * @returns {number | null}
 */
export function parseReadyPort(line) {
  if (typeof line !== 'string') return null;
  const match = line.match(READY_PORT_PATTERN);
  if (!match) return null;
  const port = Number.parseInt(match[1], 10);
  return Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}

/**
 * Electron rejects an in-flight loadFile / loadURL with ERR_ABORTED (-3) when a
 * newer navigation supersedes it (for example, the backend becomes ready while
 * the startup screen is still loading).
 * @param {unknown} error
 * @returns {boolean}
 */
export function isNavigationAborted(error) {
  if (!error || typeof error !== 'object') return false;
  const err = /** @type {{ code?: unknown; errno?: unknown; message?: unknown }} */ (error);
  return err.code === 'ERR_ABORTED'
    || err.errno === -3
    || (typeof err.message === 'string' && err.message.includes('ERR_ABORTED'));
}

/**
 * Coordinate parallel backend boot and BrowserWindow creation so neither blocks
 * the other, while preserving startup errors, ignoring superseded startup-page
 * aborts, and respecting early quit.
 *
 * @param {{
 *   startupPage: string;
 *   logPath: string;
 *   isPackaged: boolean;
 *   diag?: (msg: string) => void;
 * }} options
 */
export function createStartupCoordinator({ startupPage, logPath, isPackaged, diag = () => {} }) {
  /** @type {{ isDestroyed(): boolean; loadFile(filePath: string, options?: { search?: string }): Promise<void>; loadURL(url: string): Promise<void> } | null} */
  let mainWindow = null;
  let assignedPort = 0;
  let backendFailed = false;
  /** @type {string | null} */
  let pendingError = null;
  let quitting = false;

  function hasLiveWindow() {
    return Boolean(mainWindow && !mainWindow.isDestroyed());
  }

  /** @param {unknown} error */
  function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
  }

  /** @param {string} detail */
  function loadErrorPage(detail) {
    if (!hasLiveWindow()) return;
    const state = new URLSearchParams({ error: detail, log: logPath });
    if (!isPackaged) state.set('development', '1');
    void Promise.resolve(mainWindow.loadFile(startupPage, { search: state.toString() }))
      .catch((error) => {
        if ((quitting || !hasLiveWindow()) && isNavigationAborted(error)) return;
        diag(`could not display startup error: ${errorMessage(error)}`);
      });
  }

  /** @param {number} port */
  function loadDashboard(port) {
    if (!hasLiveWindow()) return;
    void Promise.resolve(mainWindow.loadURL(`http://localhost:${port}`))
      .catch((error) => {
        if (quitting || backendFailed || !hasLiveWindow()) return;
        reportBackendError(`Could not open the local dashboard: ${errorMessage(error)}`);
      });
  }

  /** @param {string} detail */
  function reportBackendError(detail) {
    if (quitting || backendFailed) return;
    backendFailed = true;
    pendingError = detail;
    if (hasLiveWindow()) {
      loadErrorPage(detail);
    }
  }

  /**
   * Record that the backend is listening on `port`. Returns true the first time
   * a valid port is accepted so the caller can clear its startup timer.
   * @param {number} port
   * @returns {boolean}
   */
  function reportBackendReady(port) {
    if (quitting || backendFailed || assignedPort) return false;
    assignedPort = port;
    diag(`backend ready on port ${assignedPort}`);
    if (hasLiveWindow()) {
      loadDashboard(assignedPort);
    }
    return true;
  }

  /**
   * Attach the BrowserWindow as soon as it is created and navigate it according
   * to the current backend state without blocking backend startup.
   * @param {{ isDestroyed(): boolean; loadFile(filePath: string, options?: { search?: string }): Promise<void>; loadURL(url: string): Promise<void> }} win
   */
  function attachWindow(win) {
    mainWindow = win;
    if (quitting || !hasLiveWindow()) return;
    if (backendFailed && pendingError !== null) {
      loadErrorPage(pendingError);
      return;
    }
    if (assignedPort) {
      loadDashboard(assignedPort);
      return;
    }
    void Promise.resolve(mainWindow.loadFile(startupPage)).catch((error) => {
      if (isNavigationAborted(error) && (assignedPort || backendFailed || quitting || !hasLiveWindow())) return;
      diag(`could not display startup screen: ${errorMessage(error)}`);
    });
  }

  function markQuitting() {
    quitting = true;
  }

  return {
    attachWindow,
    reportBackendReady,
    reportBackendError,
    markQuitting,
    getAssignedPort: () => assignedPort,
    hasFailed: () => backendFailed,
    isQuitting: () => quitting,
  };
}
