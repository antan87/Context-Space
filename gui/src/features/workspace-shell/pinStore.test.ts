import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_PINS_PER_WORKSPACE,
  addArtifactPin,
  addSessionPin,
  clearWorkspacePins,
  formatPinCitation,
  getWorkspacePins,
  isArtifactPinned,
  isSessionPinned,
  removePin,
  resetPinStoreCacheForTest,
  shortSessionLabel,
  subscribeWorkspacePins,
  toggleArtifactPin,
  toggleSessionPin,
} from './pinStore.js';

describe('pinStore', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => { store.set(key, value); },
      removeItem: (key: string) => { store.delete(key); },
    });
    resetPinStoreCacheForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPinStoreCacheForTest();
  });

  it('adds, deduplicates, toggles, and removes session and artifact pins per workspace', () => {
    const listener = vi.fn();
    const unsub = subscribeWorkspacePins(listener);

    const s1 = addSessionPin('ws-a', '5173');
    expect(s1).toMatchObject({ kind: 'session', url: 'http://localhost:5173/', label: ':5173' });
    const sDup = addSessionPin('ws-a', 'http://localhost:5173/');
    expect(sDup?.id).toBe(s1?.id);
    expect(isSessionPinned('ws-a', 'http://localhost:5173/')).toBe(true);
    expect(isSessionPinned('ws-b', 'http://localhost:5173/')).toBe(false);

    const a1 = addArtifactPin('ws-a', { path: 'design/pricing.html', label: 'pricing.html', fileKind: 'html' });
    const a2 = addArtifactPin('ws-a', { path: 'design/pricing.html', repo: 'web', fileKind: 'html' });
    expect(a1?.id).not.toBe(a2?.id);
    expect(isArtifactPinned('ws-a', 'design/pricing.html')).toBe(true);
    expect(isArtifactPinned('ws-a', 'design/pricing.html', 'web')).toBe(true);

    expect(formatPinCitation(s1!)).toBe('http://localhost:5173/');
    expect(formatPinCitation(a1!)).toBe('design/pricing.html');
    expect(formatPinCitation(a2!)).toBe('web/design/pricing.html');

    expect(toggleSessionPin('ws-a', 'http://localhost:5173/')).toBe(false);
    expect(isSessionPinned('ws-a', 'http://localhost:5173/')).toBe(false);
    expect(toggleArtifactPin('ws-a', { path: 'design/pricing.html' })).toBe(false);
    expect(isArtifactPinned('ws-a', 'design/pricing.html')).toBe(false);

    removePin('ws-a', a2!.id);
    expect(getWorkspacePins('ws-a')).toEqual([]);
    expect(listener).toHaveBeenCalled();

    unsub();
  });

  it('caps pins at MAX_PINS_PER_WORKSPACE and formats concise session labels', () => {
    for (let i = 0; i < MAX_PINS_PER_WORKSPACE + 5; i++) {
      addSessionPin('ws-cap', `http://localhost:${3000 + i}/`);
    }
    expect(getWorkspacePins('ws-cap')).toHaveLength(MAX_PINS_PER_WORKSPACE);
    expect(getWorkspacePins('ws-cap')[0]).toMatchObject({ url: 'http://localhost:3005/' });

    expect(shortSessionLabel('http://localhost:5173/')).toBe(':5173');
    expect(shortSessionLabel('http://localhost:5173/checkout/')).toBe(':5173/checkout');
    expect(shortSessionLabel('https://example.com/docs/')).toBe('example.com/docs');

    clearWorkspacePins('ws-cap');
    expect(getWorkspacePins('ws-cap')).toEqual([]);
  });

  it('persists pins across cache resets (reload simulation)', () => {
    addArtifactPin('ws-persist', { path: 'demos/v2.mp4', fileKind: 'video' });
    resetPinStoreCacheForTest();
    expect(getWorkspacePins('ws-persist')).toHaveLength(1);
    expect(getWorkspacePins('ws-persist')[0]).toMatchObject({
      kind: 'artifact',
      path: 'demos/v2.mp4',
      label: 'v2.mp4',
      fileKind: 'video',
    });
  });
});
