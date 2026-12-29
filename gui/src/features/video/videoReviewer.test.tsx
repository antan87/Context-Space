import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { VideoReviewer } from './VideoReviewer.js';

describe('VideoReviewer', () => {
  it('renders lean transport controls without a stacked header', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(VideoReviewer, {
          workspaceId: 'ws-1',
          path: 'demos/demo.mp4',
          onAskInCLI: () => {},
        }),
      ),
    );

    expect(html).toContain('data-video-reviewer=""');
    expect(html).not.toContain('<header');
    expect(html).toContain('aria-label="Video timeline"');
    expect(html).toContain('aria-label="Play"');
    expect(html).toContain('aria-label="Step back 1 frame"');
    expect(html).toContain('aria-label="Step forward 1 frame"');
    expect(html).toContain('aria-label="Loop video"');
    expect(html).toContain('aria-label="Playback speed"');
    expect(html).toContain('aria-label="Mute"');
    expect(html).toContain('00:00.0 / --:--.-');
    expect(html).toContain('Comment at 00:00.0');
  });

  it('hides Comment button when Chat callback is unavailable', () => {
    const html = renderToStaticMarkup(
      createElement(
        QueryClientProvider,
        { client: new QueryClient() },
        createElement(VideoReviewer, {
          workspaceId: 'ws-1',
          path: 'demos/demo.mp4',
        }),
      ),
    );

    expect(html).toContain('data-video-reviewer=""');
    expect(html).not.toContain('Comment at ');
  });
});
