import { renderToStaticMarkup } from 'react-dom/server';
import type { ReactElement, ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShareDocumentMenu, type ShareDocumentMenuProps } from './ShareDocumentMenu.js';
import { copyFormattedDocument, downloadStandaloneHtml, inlineLocalImages, printStandaloneHtml } from './documentShare.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';

const harness = vi.hoisted(() => ({
  actions: new Map<string, () => void>(),
  setStatus: vi.fn(),
  cleanup: undefined as (() => void) | undefined,
}));

// Run the component with its menu items inline so Node's static renderer can
// inspect the normally portaled actions. Chromium covers focus and Escape.
vi.mock('../../design/index.js', () => ({
  Button: ({ children }: { children?: ReactNode }) => <button>{children}</button>,
  Menu: ({ children }: { children: ReactNode }) => <>{children}</>,
  MenuTrigger: ({ children, disabled }: { children: ReactNode; disabled?: boolean }) => <button disabled={disabled}>{children}</button>,
  MenuPopup: ({ children }: { children: ReactNode }) => <div role="menu">{children}</div>,
  MenuItem: ({ children, onClick, disabled, render }: {
    children: string; onClick?: () => void; disabled?: boolean; render?: ReactElement<{ href: string; download: string }>;
  }) => {
    if (onClick && !disabled) harness.actions.set(children, onClick);
    return render
      ? <a role="menuitem" {...render.props}>{children}</a>
      : <button role="menuitem" disabled={disabled}>{children}</button>;
  },
  MenuSeparator: () => <hr />,
}));

vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: () => [null, harness.setStatus],
  useEffect: (setup: () => () => void) => { harness.cleanup = setup(); },
  useLayoutEffect: (setup: () => () => void) => { harness.cleanup = setup(); },
}));

vi.mock('./documentShare.js', () => ({
  copyFormattedDocument: vi.fn(),
  buildStandaloneHtmlDocument: vi.fn(),
  downloadStandaloneHtml: vi.fn(),
  exportFilenameFor: vi.fn(),
  inlineLocalImages: vi.fn(),
  printStandaloneHtml: vi.fn(),
  renderMarkdownToSanitizedHtml: vi.fn(),
}));
vi.mock('../../lib/clipboard.js', () => ({ safeCopyToClipboard: vi.fn(), copyPictureToClipboard: vi.fn() }));

const base: ShareDocumentMenuProps = {
  docPath: 'notes/Report.md',
  kind: 'markdown',
  content: '# Report\n\n<!-- retained in source -->',
  fileUrl: '/files/Report.md',
  downloadHref: '/files/Report.md?download=1',
};

function render(props: Partial<ShareDocumentMenuProps> = {}) {
  return renderToStaticMarkup(<ShareDocumentMenu {...base} {...props} />);
}

afterEach(() => {
  harness.cleanup?.();
  harness.cleanup = undefined;
  harness.actions.clear();
  vi.resetAllMocks();
  vi.useRealTimers();
});

describe('ShareDocumentMenu', () => {
  it.each([
    ['markdown', ['Copy formatted', 'Copy Markdown', 'Download original', 'Export standalone HTML', 'Print / Save as PDF']],
    ['text', ['Copy formatted', 'Copy text', 'Download original', 'Export standalone HTML', 'Print / Save as PDF']],
    ['html', ['Copy formatted', 'Copy HTML source', 'Download original', 'Print / Save as PDF']],
    ['image', ['Copy picture', 'Download original']],
    ['pdf', ['Download original']],
    ['download', ['Download original']],
  ] as const)('offers the right actions for %s files', (kind, actions) => {
    const html = render({ kind });
    expect(Array.from(html.matchAll(/role="menuitem"[^>]*>([^<]+)</g), match => match[1])).toEqual(actions);
    expect(html).toContain('href="/files/Report.md?download=1" download="Report.md"');
    expect(html).toContain('role="status" aria-live="polite"');
  });

  it('lets users download the original while text is still loading', () => {
    const html = render({ content: undefined });
    expect(html.match(/role="menuitem" disabled=""/g)).toHaveLength(4);
    expect(html).toContain('Download original');
    expect([...harness.actions.keys()].filter(name => name !== 'Download original')).toEqual([]);
  });

  it('reports both copies, preserves raw source, and clears the most recent status after 2.5 seconds', async () => {
    vi.useFakeTimers();
    vi.mocked(copyFormattedDocument).mockResolvedValue({ ok: true, mode: 'formatted', message: 'Copied formatted' });
    vi.mocked(safeCopyToClipboard).mockResolvedValue(true);
    render();

    harness.actions.get('Copy formatted')?.();
    await vi.advanceTimersByTimeAsync(2000);
    expect(copyFormattedDocument).toHaveBeenCalledWith({ kind: 'markdown', content: base.content });
    expect(harness.setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Copied formatted' }));

    harness.actions.get('Copy Markdown')?.();
    await vi.advanceTimersByTimeAsync(600);
    expect(safeCopyToClipboard).toHaveBeenCalledWith(base.content);
    expect(harness.setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Copied Markdown' }));
    await vi.advanceTimersByTimeAsync(1900);
    expect(harness.setStatus).toHaveBeenLastCalledWith(null);
  });

  it('ignores a stale result and invalidates pending feedback on unmount', async () => {
    vi.useFakeTimers();
    const first = Promise.withResolvers<Awaited<ReturnType<typeof copyFormattedDocument>>>();
    const pending = Promise.withResolvers<boolean>();
    vi.mocked(copyFormattedDocument).mockReturnValue(first.promise);
    vi.mocked(safeCopyToClipboard).mockResolvedValueOnce(true).mockReturnValueOnce(pending.promise);
    render();
    harness.actions.get('Copy formatted')?.();
    harness.actions.get('Copy Markdown')?.();
    await vi.advanceTimersByTimeAsync(1);
    first.resolve({ ok: false, mode: 'plain', message: 'Old failure' });
    await vi.advanceTimersByTimeAsync(1);
    expect(harness.setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Copied Markdown' }));

    harness.actions.get('Copy Markdown')?.();
    harness.cleanup?.();
    harness.setStatus.mockClear();
    pending.resolve(true);
    await vi.runAllTimersAsync();
    expect(harness.setStatus).not.toHaveBeenCalled();
  });

  it('aborts pending image work when Download original starts and skips the stale export', async () => {
    const images = Promise.withResolvers<string>();
    vi.mocked(inlineLocalImages).mockReturnValue(images.promise);
    render({ resolveImageUrl: src => src });
    harness.actions.get('Export standalone HTML')?.();
    await vi.dynamicImportSettled();
    expect(inlineLocalImages).toHaveBeenCalledOnce();
    const signal = vi.mocked(inlineLocalImages).mock.calls[0][3];

    harness.actions.get('Download original')?.();
    images.resolve('<p>Report</p>');
    await images.promise;
    expect(signal?.aborted).toBe(true);
    expect(downloadStandaloneHtml).not.toHaveBeenCalled();
    expect(printStandaloneHtml).not.toHaveBeenCalled();
  });

  it('aborts a pending print when the menu unmounts', async () => {
    const load = Promise.withResolvers<void>();
    const print = vi.fn();
    vi.mocked(printStandaloneHtml).mockImplementation(async (_html, options) => {
      await load.promise;
      if (options?.signal?.aborted) return { ok: false };
      print();
      return { ok: true };
    });
    render();
    harness.actions.get('Print / Save as PDF')?.();
    await vi.dynamicImportSettled();
    expect(printStandaloneHtml).toHaveBeenCalledOnce();

    harness.cleanup?.();
    load.resolve();
    await load.promise;
    expect(print).not.toHaveBeenCalled();
    expect(downloadStandaloneHtml).not.toHaveBeenCalled();
  });

  it('reports a share module load failure and keeps source copy usable', async () => {
    const loadShare = vi.fn(() => { throw new Error('Failed to load share module'); });
    vi.doMock('./documentShare.js', loadShare);
    vi.mocked(copyFormattedDocument).mockResolvedValue({ ok: true, mode: 'formatted', message: 'Copied formatted' });
    vi.mocked(safeCopyToClipboard).mockResolvedValue(true);
    try {
      expect(render()).toContain('role="status"');
      expect(loadShare).not.toHaveBeenCalled();
      harness.actions.get('Copy formatted')?.();
      await vi.dynamicImportSettled();

      expect.soft(harness.setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Could not copy document' }));
      expect.soft(loadShare).toHaveBeenCalledOnce();
      harness.actions.get('Copy Markdown')?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(harness.setStatus).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Copied Markdown' }));
    } finally {
      vi.doUnmock('./documentShare.js');
    }
  });
});
