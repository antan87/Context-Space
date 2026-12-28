import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getWorkspacePins, resetPinStoreCacheForTest } from '../workspace-shell/pinStore.js';
import { LiveVideo } from './LiveVideo.js';

describe('LiveVideo', () => {
  beforeEach(() => {
    const bag = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => { bag.set(k, v); },
      removeItem: (k: string) => { bag.delete(k); },
    });
    resetPinStoreCacheForTest();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetPinStoreCacheForTest();
  });

  it('renders inline video card controls without nesting buttons', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(LiveVideo, {
          workspaceId: 'ws-1',
          file: { path: 'demos/onboarding.mp4', name: 'onboarding.mp4', kind: 'video', entry: 1, live: false },
          onOpen: () => {},
          onRefused: () => {},
        }),
      ),
    );
    expect(html).toContain('data-live-video=""');
    expect(html).toContain('aria-label="Play onboarding.mp4"');
    expect(html).toContain('aria-label="Pin onboarding.mp4"');
    expect(html).toContain('aria-label="Review onboarding.mp4 beside chat"');
    expect(getWorkspacePins('ws-1')).toHaveLength(0);
  });
});
