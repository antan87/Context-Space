import { describe, expect, it } from 'vitest';
import { mergeDesktopBrowserState, shouldApplyNavigationError } from './desktopBrowserState.js';
import { computeDesktopBrowserBounds } from './useDesktopBrowserBounds.js';

const baseState = (overrides: Partial<ContextSpaceDesktopBrowserState> = {}): ContextSpaceDesktopBrowserState => ({
  workspaceId: 'ws-1',
  url: 'http://localhost:5173/',
  title: 'Test',
  canGoBack: false,
  canGoForward: false,
  loading: false,
  devToolsOpen: false,
  error: null,
  seq: 1,
  ...overrides,
});

describe('mergeDesktopBrowserState', () => {
  it('accepts newer sequence numbers in normal arrival order', () => {
    const s1 = baseState({ seq: 2, loading: true });
    const s2 = baseState({ seq: 3, loading: false });
    expect(mergeDesktopBrowserState(s1, s2)).toBe(s2);
  });

  it('rejects stale loading=true reply arriving after loading=false event', () => {
    const newer = baseState({ seq: 5, loading: false });
    const stale = baseState({ seq: 4, loading: true });
    expect(mergeDesktopBrowserState(newer, stale)).toBe(newer);
  });

  it('rejects stale getState response arriving after push event and ignores equal seq', () => {
    const pushed = baseState({ seq: 3, url: 'http://localhost:5173/next', loading: false });
    const initial = baseState({ seq: 1, url: 'http://localhost:5173/', loading: true });
    expect(mergeDesktopBrowserState(pushed, initial)).toBe(pushed);
    expect(mergeDesktopBrowserState(pushed, baseState({ seq: 3, loading: true }))).toBe(pushed);
  });

  it('replaces state when workspaceId changes or seq is absent (legacy bridge)', () => {
    const ws1 = baseState({ workspaceId: 'ws-1', seq: 10 });
    const ws2 = baseState({ workspaceId: 'ws-2', seq: 1 });
    expect(mergeDesktopBrowserState(ws1, ws2)).toBe(ws2);

    const legacy = baseState({ seq: undefined, loading: false });
    const legacyNext = baseState({ seq: undefined, loading: true });
    expect(mergeDesktopBrowserState(legacy, legacyNext)).toBe(legacyNext);
  });
});

describe('shouldApplyNavigationError', () => {
  it('ignores ok, aborted, missing-error, and stale navigation failures', () => {
    const current = baseState({ seq: 8, error: null });
    expect(shouldApplyNavigationError(current, { ok: true, error: 'ignored' })).toBe(false);
    expect(shouldApplyNavigationError(current, { ok: false, aborted: true, error: 'ERR_ABORTED' })).toBe(false);
    expect(shouldApplyNavigationError(current, { ok: false })).toBe(false);
    expect(shouldApplyNavigationError(current, { ok: false, error: 'old', state: baseState({ seq: 7 }) })).toBe(false);
  });

  it('applies current errors and validation errors without state', () => {
    const current = baseState({ seq: 8 });
    expect(shouldApplyNavigationError(current, { ok: false, error: 'Blocked URL' })).toBe(true);
    expect(shouldApplyNavigationError(current, { ok: false, error: 'Failed', state: baseState({ seq: 8 }) })).toBe(true);
    expect(shouldApplyNavigationError(current, { ok: false, error: 'Failed', state: baseState({ seq: 9 }) })).toBe(true);
  });
});

describe('computeDesktopBrowserBounds', () => {
  it('clips horizontal overflow on both left and right edges to the stage client rect', () => {
    const clipped = computeDesktopBrowserBounds({
      hostRect: { left: 420, top: 100, right: 1380, bottom: 760 },
      clipRects: [{ left: 596, top: 96, right: 1185, bottom: 772 }],
      windowSize: { width: 1200, height: 800 },
      viewportWidth: 1280,
    });
    expect(clipped).toEqual({
      bounds: { x: 596, y: 100, width: 589, height: 660, viewportWidth: 1280 },
      visible: true,
    });
  });

  it('clips vertical overflow in short windows and rounds fractional edges strictly inward', () => {
    const clipped = computeDesktopBrowserBounds({
      hostRect: { left: 600.2, top: 95.3, right: 1180.9, bottom: 520.8 },
      clipRects: [{ left: 596.4, top: 100.1, right: 1180.4, bottom: 472.7 }],
      windowSize: { width: 1200, height: 500 },
      viewportWidth: 768,
    });
    expect(clipped).toEqual({
      bounds: { x: 601, y: 101, width: 579, height: 371, viewportWidth: 768 },
      visible: true,
    });
  });

  it('marks completely offscreen hosts invisible', () => {
    const clipped = computeDesktopBrowserBounds({
      hostRect: { left: 100, top: 100, right: 400, bottom: 400 },
      clipRects: [{ left: 596, top: 100, right: 1185, bottom: 772 }],
      windowSize: { width: 1200, height: 800 },
      viewportWidth: 390,
    });
    expect(clipped).toEqual({
      bounds: { x: 596, y: 100, width: 0, height: 0, viewportWidth: 390 },
      visible: false,
    });
  });
});
