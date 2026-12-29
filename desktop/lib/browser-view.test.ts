import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { createBrowserViewController } from './browser-view.js';

function createHarness(contentSize: [number, number] = [1200, 800]) {
  const sentStates: Array<Record<string, unknown>> = [];
  const createdViews: FakeView[] = [];
  const childViews: FakeView[] = [];
  let loadImpl: (url: string) => Promise<void> = async () => {};

  class FakeWebContents extends EventEmitter {
    destroyed = false;
    loading = false;
    currentUrl = '';
    currentTitle = '';
    zoomFactors: number[] = [];
    navigationHistory = {
      canGoBack: () => false,
      canGoForward: () => false,
      goBack: () => {},
      goForward: () => {},
    };
    setWindowOpenHandler() {}
    isDestroyed() { return this.destroyed; }
    isLoading() { return this.loading; }
    getURL() { return this.currentUrl; }
    getTitle() { return this.currentTitle; }
    setZoomFactor(factor: number) { this.zoomFactors.push(factor); }
    stop() { this.loading = false; }
    reload() {}
    canGoBack() { return false; }
    canGoForward() { return false; }
    goBack() {}
    goForward() {}
    isDevToolsOpened() { return false; }
    openDevTools() {}
    closeDevTools() {}
    close() { this.destroyed = true; }
    async loadURL(url: string) {
      this.currentUrl = url;
      return loadImpl(url);
    }
  }

  class FakeView {
    webContents = new FakeWebContents();
    bounds: Array<{ x: number; y: number; width: number; height: number }> = [];
    visible: boolean[] = [];
    setBounds(b: { x: number; y: number; width: number; height: number }) { this.bounds.push(b); }
    setVisible(v: boolean) { this.visible.push(v); }
  }

  const fakeViewClass = class extends FakeView {
    constructor() {
      super();
      createdViews.push(this);
    }
  };

  const fakeSession = {
    fromPartition: vi.fn(() => ({
      setPermissionRequestHandler: vi.fn(),
    })),
  };

  const appZoom = { factor: 1 };
  const mainWindow = {
    isDestroyed: () => false,
    getContentSize: () => contentSize,
    webContents: {
      getZoomFactor: () => appZoom.factor,
      send: (_channel: string, payload: Record<string, unknown>) => {
        sentStates.push(payload);
      },
    },
    contentView: {
      addChildView: (view: FakeView) => {
        if (!childViews.includes(view)) childViews.push(view);
      },
      removeChildView: (view: FakeView) => {
        const idx = childViews.indexOf(view);
        if (idx >= 0) childViews.splice(idx, 1);
      },
    },
  };

  const controller = createBrowserViewController({
    WebContentsView: fakeViewClass as never,
    session: fakeSession as never,
    getMainWindow: () => mainWindow as never,
    getAssignedPort: () => 43123,
  });

  return {
    controller,
    appZoom,
    sentStates,
    createdViews,
    childViews,
    setLoadImpl: (fn: (url: string) => Promise<void>) => { loadImpl = fn; },
  };
}

describe('desktop browser view controller', () => {
  it('assigns monotonic seq numbers across events, navigations, and view recreate', async () => {
    const h = createHarness();
    await h.controller.navigate('ws-1', 'http://localhost:5173/');
    const view1 = h.createdViews[0]!;
    view1.webContents.emit('did-start-loading');
    view1.webContents.emit('did-navigate', {}, 'http://localhost:5173/');
    view1.webContents.emit('did-stop-loading');
    view1.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', 'http://localhost:5173/', true);

    const seqs1 = h.sentStates.map((s) => Number(s.seq));
    expect(seqs1.length).toBeGreaterThanOrEqual(5);
    for (let i = 1; i < seqs1.length; i += 1) {
      expect(seqs1[i]).toBeGreaterThan(seqs1[i - 1]!);
    }

    h.controller.destroy('ws-1');
    await h.controller.navigate('ws-1', 'http://localhost:5174/');
    const lastSeqBefore = seqs1[seqs1.length - 1]!;
    const latest = h.controller.getState('ws-1');
    expect(latest.seq).toBeGreaterThan(lastSeqBefore);
  });

  it('reconciles loading=false when loadURL resolves after load completes and sequences did-stop-loading strictly higher', async () => {
    const h = createHarness();
    let resolveLoad!: () => void;
    h.setLoadImpl(() => new Promise<void>((resolve) => { resolveLoad = resolve; }));

    const navPromise = h.controller.navigate('ws-1', 'http://localhost:5173/');
    const view = h.createdViews[0]!;
    view.webContents.loading = true;
    view.webContents.emit('did-start-loading');
    const startSeq = Number(h.sentStates[h.sentStates.length - 1]!.seq);

    resolveLoad();
    view.webContents.loading = false;
    const result = await navPromise;
    expect(result.ok).toBe(true);
    expect(result.state?.loading).toBe(false);
    expect(Number(result.state?.seq)).toBeGreaterThan(startSeq);

    // If a later did-stop-loading arrives afterwards, its seq is strictly higher than the navigate seq.
    view.webContents.emit('did-stop-loading');
    const stopEvent = h.sentStates[h.sentStates.length - 1]!;
    expect(stopEvent.loading).toBe(false);
    expect(Number(stopEvent.seq)).toBeGreaterThan(Number(result.state?.seq));
  });

  it('treats ERR_ABORTED (-3) as benign without clobbering loading or error', async () => {
    const h = createHarness();
    h.setLoadImpl(async () => {
      const err = Object.assign(new Error('ERR_ABORTED'), { errno: -3, code: 'ERR_ABORTED' });
      throw err;
    });

    const result = await h.controller.navigate('ws-1', 'http://localhost:5173/');
    expect(result.ok).toBe(true);
    expect(result.aborted).toBe(true);
    expect(result.error).toBeUndefined();
    expect(h.controller.getState('ws-1').error).toBeNull();
  });

  it('places the page where the app shows its panel, also when the app itself is zoomed', async () => {
    const h = createHarness([1200, 800]);
    await h.controller.navigate('ws-1', 'http://localhost:5173/');
    const view = h.createdViews[0]!;
    const place = (viewportWidth: number | null, width = 500) => {
      h.controller.setBounds('ws-1', { x: 701, y: 101, width, height: 600, viewportWidth } as never, true);
      return { bounds: view.bounds[view.bounds.length - 1], zoom: view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1] };
    };
    h.appZoom.factor = 0.8;
    expect(place(null)).toEqual({ bounds: { x: 561, y: 81, width: 399, height: 479 }, zoom: 0.8 });
    // A phone of 390 px stays 390 px wide for the page.
    expect(place(390, 390).zoom).toBeCloseTo(0.8, 2);
    h.appZoom.factor = 1.25;
    expect(place(null, 200)).toEqual({ bounds: { x: 877, y: 127, width: 249, height: 673 }, zoom: 1.25 });
    h.appZoom.factor = 1;
    expect(place(null)).toEqual({ bounds: { x: 701, y: 101, width: 499, height: 600 }, zoom: 1 });
  });

  it('clamps bounds to content size, scales zoomFactor for fixed viewports, and reapplies on load events', async () => {
    const h = createHarness([1200, 800]);
    await h.controller.navigate('ws-1', 'http://localhost:5173/');
    const view = h.createdViews[0]!;

    h.controller.setBounds('ws-1', { x: 596, y: 120, width: 768, height: 800, viewportWidth: 768 } as never, true);
    expect(view.bounds[view.bounds.length - 1]).toEqual({ x: 596, y: 120, width: 604, height: 680 });
    expect(view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1]).toBeCloseTo(604 / 768, 5);

    h.controller.setBounds('ws-1', { x: 596, y: 120, width: 100, height: 400, viewportWidth: 1280 } as never, true);
    expect(view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1]).toBe(0.25);

    const beforeEvents = view.webContents.zoomFactors.length;
    view.webContents.emit('dom-ready');
    view.webContents.emit('did-finish-load');
    expect(view.webContents.zoomFactors.length).toBe(beforeEvents + 2);
    expect(view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1]).toBe(0.25);

    // Resets to 1 when viewportWidth is null (Fill) or fits within visible width.
    h.controller.setBounds('ws-1', { x: 596, y: 120, width: 604, height: 680, viewportWidth: null } as never, true);
    expect(view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1]).toBe(1);

    h.controller.setBounds('ws-1', { x: 596, y: 120, width: 604, height: 680, viewportWidth: 390 } as never, true);
    expect(view.webContents.zoomFactors[view.webContents.zoomFactors.length - 1]).toBe(1);

    // Clamped to zero width detaches the native view.
    h.controller.setBounds('ws-1', { x: 1300, y: 120, width: 400, height: 400, viewportWidth: 400 } as never, true);
    expect(h.childViews).toHaveLength(0);
  });
});
