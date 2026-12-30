import { describe, expect, it } from 'vitest';
import { createStartupCoordinator, isNavigationAborted, parseReadyPort } from './startup.js';

interface Deferred<T = void> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
}

function deferred<T = void>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeFakeWindow() {
  let destroyed = false;
  const fileCalls: Array<{ filePath: string; options?: { search?: string }; done: Deferred }> = [];
  const urlCalls: Array<{ url: string; done: Deferred }> = [];

  const win = {
    isDestroyed: () => destroyed,
    destroy: () => { destroyed = true; },
    loadFile: (filePath: string, options?: { search?: string }) => {
      const done = deferred();
      fileCalls.push({ filePath, options, done });
      return done.promise;
    },
    loadURL: (url: string) => {
      const done = deferred();
      urlCalls.push({ url, done });
      return done.promise;
    },
  };

  return { win, fileCalls, urlCalls };
}

function abortError(): Error & { code: string; errno: number } {
  const err = new Error('ERR_ABORTED (-3) loading startup/index.html') as Error & { code: string; errno: number };
  err.code = 'ERR_ABORTED';
  err.errno = -3;
  return err;
}

describe('parseReadyPort', () => {
  it('parses CONTEXTSPACE and NEXUSFLOW ready tokens and rejects invalid ports', () => {
    expect(parseReadyPort('CONTEXTSPACE_READY_PORT=43123')).toBe(43123);
    expect(parseReadyPort('prefix NEXUSFLOW_READY_PORT=8080 suffix')).toBe(8080);
    expect(parseReadyPort('CONTEXTSPACE_READY_PORT=0')).toBeNull();
    expect(parseReadyPort('CONTEXTSPACE_READY_PORT=70000')).toBeNull();
    expect(parseReadyPort('listening on port 3000')).toBeNull();
  });
});

describe('isNavigationAborted', () => {
  it('recognizes Electron ERR_ABORTED errors by code, errno, or message', () => {
    expect(isNavigationAborted(abortError())).toBe(true);
    expect(isNavigationAborted({ code: 'ERR_ABORTED' })).toBe(true);
    expect(isNavigationAborted({ errno: -3 })).toBe(true);
    expect(isNavigationAborted(new Error('ERR_ABORTED (-3) loading file:///startup/index.html'))).toBe(true);
    expect(isNavigationAborted(new Error('ERR_FILE_NOT_FOUND (-6)'))).toBe(false);
    expect(isNavigationAborted(null)).toBe(false);
  });
});

describe('createStartupCoordinator', () => {
  const baseOptions = {
    startupPage: '/app/startup/index.html',
    logPath: '/tmp/contextspace-desktop.log',
    isPackaged: true,
  };

  it('ignores ERR_ABORTED on the startup screen when the backend becomes ready first', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, diag: (m) => logs.push(m) });
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.attachWindow(win);
    expect(fileCalls).toHaveLength(1);
    expect(fileCalls[0].filePath).toBe(baseOptions.startupPage);
    expect(fileCalls[0].options).toBeUndefined();

    // Backend finishes booting while startup/index.html is still loading.
    expect(startup.reportBackendReady(51234)).toBe(true);
    expect(startup.getAssignedPort()).toBe(51234);
    expect(urlCalls).toHaveLength(1);
    expect(urlCalls[0].url).toBe('http://localhost:51234');

    // Electron aborts the superseded startup page load.
    fileCalls[0].done.reject(abortError());
    urlCalls[0].done.resolve();
    await flushMicrotasks();

    expect(startup.hasFailed()).toBe(false);
    expect(fileCalls).toHaveLength(1);
    expect(logs).toEqual(['backend ready on port 51234']);
  });

  it('loads the dashboard directly when the backend is ready before the window exists', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, diag: (m) => logs.push(m) });
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    expect(startup.reportBackendReady(54321)).toBe(true);
    expect(startup.reportBackendReady(54322)).toBe(false);
    expect(startup.getAssignedPort()).toBe(54321);

    startup.attachWindow(win);
    expect(fileCalls).toHaveLength(0);
    expect(urlCalls).toHaveLength(1);
    expect(urlCalls[0].url).toBe('http://localhost:54321');
    urlCalls[0].done.resolve();
    await flushMicrotasks();

    expect(startup.hasFailed()).toBe(false);
    expect(logs).toEqual(['backend ready on port 54321']);
  });

  it('preserves a backend failure that occurs before the window exists and shows the first error once attached', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, isPackaged: false, diag: (m) => logs.push(m) });
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.reportBackendError('Failed to launch the backend process: ENOENT');
    // Follow-up exit or ready events must not overwrite the first failure.
    startup.reportBackendError('The backend process stopped unexpectedly (code 1, signal none).');
    expect(startup.reportBackendReady(41000)).toBe(false);

    expect(startup.hasFailed()).toBe(true);
    expect(startup.getAssignedPort()).toBe(0);

    startup.attachWindow(win);
    expect(urlCalls).toHaveLength(0);
    expect(fileCalls).toHaveLength(1);
    expect(fileCalls[0].filePath).toBe(baseOptions.startupPage);

    const search = new URLSearchParams(fileCalls[0].options?.search);
    expect(search.get('error')).toBe('Failed to launch the backend process: ENOENT');
    expect(search.get('log')).toBe(baseOptions.logPath);
    expect(search.get('development')).toBe('1');
    fileCalls[0].done.resolve();
    await flushMicrotasks();
    expect(logs).toEqual([]);
  });

  it('omits development flag on packaged error pages and ignores startup-screen abort when failure supersedes it', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, isPackaged: true, diag: (m) => logs.push(m) });
    const { win, fileCalls } = makeFakeWindow();

    startup.attachWindow(win);
    expect(fileCalls).toHaveLength(1);

    startup.reportBackendError('The backend did not report a ready port in time.');
    expect(fileCalls).toHaveLength(2);

    const search = new URLSearchParams(fileCalls[1].options?.search);
    expect(search.get('error')).toBe('The backend did not report a ready port in time.');
    expect(search.has('development')).toBe(false);

    fileCalls[0].done.reject(abortError());
    fileCalls[1].done.resolve();
    await flushMicrotasks();
    expect(logs).toEqual([]);
  });

  it('still logs genuine startup-screen load failures while waiting for the backend', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, diag: (m) => logs.push(m) });
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.attachWindow(win);
    fileCalls[0].done.reject(new Error('ERR_FILE_NOT_FOUND (-6)'));
    await flushMicrotasks();

    expect(logs).toEqual(['could not display startup screen: ERR_FILE_NOT_FOUND (-6)']);
    expect(startup.hasFailed()).toBe(false);

    // Backend becoming ready still opens the dashboard.
    expect(startup.reportBackendReady(45678)).toBe(true);
    expect(urlCalls).toHaveLength(1);
    expect(urlCalls[0].url).toBe('http://localhost:45678');
  });

  it('shows the recovery screen when the backend exits after the dashboard has already loaded', async () => {
    const startup = createStartupCoordinator(baseOptions);
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.attachWindow(win);
    fileCalls[0].done.resolve();
    startup.reportBackendReady(40123);
    urlCalls[0].done.resolve();
    await flushMicrotasks();

    startup.reportBackendError('The backend process stopped unexpectedly (code 1, signal none).');
    expect(startup.hasFailed()).toBe(true);
    expect(fileCalls).toHaveLength(2);
    expect(new URLSearchParams(fileCalls[1].options?.search).get('error')).toContain('stopped unexpectedly');
  });

  it('shows the recovery screen if loading the dashboard URL fails unexpectedly', async () => {
    const startup = createStartupCoordinator(baseOptions);
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.attachWindow(win);
    fileCalls[0].done.resolve();
    startup.reportBackendReady(40124);
    urlCalls[0].done.reject(new Error('ERR_CONNECTION_REFUSED (-102)'));
    await flushMicrotasks();

    expect(startup.hasFailed()).toBe(true);
    expect(fileCalls).toHaveLength(2);
    expect(new URLSearchParams(fileCalls[1].options?.search).get('error'))
      .toBe('Could not open the local dashboard: ERR_CONNECTION_REFUSED (-102)');
  });

  it('does not load or report errors once quitting begins during startup', async () => {
    const logs: string[] = [];
    const startup = createStartupCoordinator({ ...baseOptions, diag: (m) => logs.push(m) });
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.attachWindow(win);
    startup.markQuitting();
    expect(startup.isQuitting()).toBe(true);

    expect(startup.reportBackendReady(49999)).toBe(false);
    startup.reportBackendError('The backend process stopped unexpectedly (code null, signal SIGKILL).');
    fileCalls[0].done.reject(abortError());
    await flushMicrotasks();

    expect(startup.getAssignedPort()).toBe(0);
    expect(startup.hasFailed()).toBe(false);
    expect(urlCalls).toHaveLength(0);
    expect(fileCalls).toHaveLength(1);
    expect(logs).toEqual([]);
  });

  it('does nothing when attachWindow runs after quit or when the window is already destroyed', async () => {
    const startup = createStartupCoordinator(baseOptions);
    const { win, fileCalls, urlCalls } = makeFakeWindow();

    startup.markQuitting();
    startup.attachWindow(win);
    expect(fileCalls).toHaveLength(0);
    expect(urlCalls).toHaveLength(0);

    const startup2 = createStartupCoordinator(baseOptions);
    const fake2 = makeFakeWindow();
    startup2.attachWindow(fake2.win);
    fake2.win.destroy();
    expect(startup2.reportBackendReady(48888)).toBe(true);
    expect(fake2.urlCalls).toHaveLength(0);
    startup2.reportBackendError('crashed after window closed');
    expect(fake2.fileCalls).toHaveLength(1);
  });
});
