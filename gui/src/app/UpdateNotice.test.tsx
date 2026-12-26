import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { UpdateNotice, UpdateNoticeContent, type UpdateNoticeProps } from './UpdateNotice.js';

const base: UpdateNoticeProps = {
  currentVersion: '2.10.0', latestVersion: '2.11.0', step: 'idle', releaseUrl: 'https://example.test/releases', canInstall: true, busy: false,
  onDownload: vi.fn(), onRestart: vi.fn(), onLater: vi.fn(),
};
const render = (props: Partial<UpdateNoticeProps>) => renderToStaticMarkup(createElement(UpdateNotice, { ...base, ...props }));
const renderContent = (props: Partial<UpdateNoticeProps>) => renderToStaticMarkup(createElement(UpdateNoticeContent, { ...base, ...props }));

describe('UpdateNotice dot', () => {
  it('names the download progress, rounded', () => {
    const html = render({ step: 'downloading', progress: 41.6, busy: true });
    expect(html).toContain('aria-label="Downloading update 42%"');
  });

  it('names a failed update and draws it in the warning colour, not the normal one', () => {
    const html = render({ step: 'error', error: 'download interrupted' });
    expect(html).toContain('aria-label="Update needs attention"');
    expect(html).toMatch(/data-testid="update-dot-mark"[^>]*class="[^"]*state-needs/);
    expect(html).not.toMatch(/data-testid="update-dot-mark"[^>]*class="[^"]*bg-primary/);
  });

  it('names an available update with both versions, in the normal colour', () => {
    const html = render({});
    expect(html).toContain('aria-label="Update available: v2.10.0 to v2.11.0"');
    expect(html).toMatch(/data-testid="update-dot-mark"[^>]*class="[^"]*bg-primary/);
  });

  it('mounts an empty polite live region with the dot, to be filled later', () => {
    expect(render({})).toMatch(/<span role="status" aria-live="polite" class="sr-only"><\/span>/);
  });

  it('explains that background downloads do not interrupt running agents', () => {
    const idleHtml = renderContent({});
    expect(idleHtml).toContain('downloads in the background without interrupting running agents');
    const downloadingHtml = renderContent({ step: 'downloading', progress: 42, busy: true });
    expect(downloadingHtml).toContain('running agents can keep working');
  });

  it('shows a busy-agent warning with Restart when idle, Restart anyway, and Cancel', () => {
    const html = renderContent({
      step: 'downloaded',
      confirmingBusyRestart: true,
      activeWork: {
        busy: true,
        count: 1,
        workspaces: ['ws-a'],
        agents: [{ agent: 'claude', alias: 'Claude', workspace: 'ws-a', status: 'working' }],
      },
      onRestartWhenIdle: vi.fn(),
      onRestartAnyway: vi.fn(),
      onCancelRestartWait: vi.fn(),
    });
    expect(html).toContain('1 agent is still working');
    expect(html).toContain('Claude in ws-a');
    expect(html).toContain('Restart when idle');
    expect(html).toContain('Restart anyway');
    expect(html).toContain('Cancel');
  });

  it('shows waiting status with Restart now and Cancel while waiting for idle', () => {
    const html = renderContent({
      step: 'downloaded',
      waitingToRestart: true,
      onRestartAnyway: vi.fn(),
      onCancelRestartWait: vi.fn(),
    });
    expect(html).toContain('Waiting for running agents to finish before restarting');
    expect(html).toContain('Restart now');
    expect(html).toContain('Cancel');
  });

  it('shows an error alert with Check again, Restart anyway, and Cancel when active-work verification fails', () => {
    const html = renderContent({
      step: 'downloaded',
      confirmingBusyRestart: true,
      activeWorkCheckError: 'Could not verify whether agents are still working. Check again or restart anyway.',
      onRetryActiveWorkCheck: vi.fn(),
      onRestartAnyway: vi.fn(),
      onCancelRestartWait: vi.fn(),
    });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not verify whether agents are still working');
    expect(html).toContain('Check again');
    expect(html).toContain('Restart anyway');
    expect(html).toContain('Cancel');
    expect(html).not.toContain('Restart &amp; Install');
  });

  it('shows waiting text alongside the error alert and Check again when polling active work fails', () => {
    const html = renderContent({
      step: 'downloaded',
      waitingToRestart: true,
      activeWorkCheckError: 'Could not verify whether agents are still working. Check again or restart anyway.',
      onRetryActiveWorkCheck: vi.fn(),
      onRestartAnyway: vi.fn(),
      onCancelRestartWait: vi.fn(),
    });
    expect(html).toContain('Waiting for running agents to finish before restarting');
    expect(html).toContain('role="alert"');
    expect(html).toContain('Could not verify whether agents are still working');
    expect(html).toContain('Check again');
    expect(html).toContain('Restart now');
    expect(html).toContain('Cancel');
  });
});
