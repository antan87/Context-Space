import DOMPurify from 'dompurify';
import { parse } from 'parse5';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildStandaloneHtmlDocument,
  copyFormattedDocument,
  downloadStandaloneHtml,
  exportFilenameFor,
  inlineLocalImages,
  printStandaloneHtml,
  renderMarkdownToSanitizedHtml,
  sanitizeHtmlForShare,
} from './documentShare.js';

// Vitest runs without a browser DOM. Assert the real sanitizer configuration here;
// documents-page.spec.ts exercises DOMPurify against untrusted HTML in Chromium.
vi.mock('dompurify', () => ({
  default: { sanitize: vi.fn((html: string) => html) },
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('document sharing formats', () => {
  it('renders semantic GFM, hides HTML comments and raw tags, and keeps literal code', () => {
    const html = renderMarkdownToSanitizedHtml([
      '# A heading', '', '**Bold** and *italic* with `inline`.', '',
      '- [x] Done', '- List', '', '1. Numbered', '', '> Quote', '',
      '| Name | Value |', '| --- | --- |', '| a | b |', '',
      '[Example](https://example.com) [Unsafe](javascript:alert%281%29)', '',
      '<!-- Private writing note -->', '', '<script>not a program</script>', '',
      '<img src="bad" onerror="bad()">', '', '```html', '<!-- shown in code -->', '```',
    ].join('\n'));
    for (const tag of ['h1', 'strong', 'em', 'code', 'ul', 'ol', 'blockquote', 'table', 'thead', 'pre']) {
      expect(html).toMatch(new RegExp(`<${tag}\\b`));
    }
    expect(html).toContain('type="checkbox"');
    expect(html).toContain('checked');
    expect(html).toContain('href="https://example.com"');
    expect(html).toContain('&lt;!-- shown in code --&gt;');
    expect(html).not.toMatch(/Private writing note|<script|onerror=|javascript:/i);
    expect(DOMPurify.sanitize).toHaveBeenCalled();
  });

  it('delegates untrusted HTML to the HTML-only sanitizer with active tags and resource attributes forbidden', () => {
    const html = '<iframe src="x"></iframe><script>bad()</script><a href="javascript:bad()" onclick="bad()">Link</a>';
    vi.mocked(DOMPurify.sanitize).mockReturnValueOnce('<a>Link</a>');
    expect(sanitizeHtmlForShare(html)).toBe('<a>Link</a>');
    expect(DOMPurify.sanitize).toHaveBeenCalledWith(html, expect.objectContaining({
      USE_PROFILES: { html: true },
      FORBID_TAGS: expect.arrayContaining(['script', 'iframe', 'object', 'embed', 'form', 'style', 'link']),
      FORBID_ATTR: expect.arrayContaining(['srcset', 'style']),
    }));
  });

  it('builds a light offline document with escaped metadata, a readable body and print rules', () => {
    const html = buildStandaloneHtmlDocument({
      title: 'Title </title><script>bad()</script>',
      path: 'docs/<img onerror=x>/notes.md',
      kind: 'markdown',
      content: '# Heading\n\n![External](https://example.com/image.png)',
    });
    expect(html).toMatch(/^<!doctype html>/);
    expect(html).toContain('<title>Title &lt;/title&gt;&lt;script&gt;bad()&lt;/script&gt;</title>');
    expect(html).toMatch(/docs\/&lt;img onerror=x&gt;\/notes\.md · Exported <time datetime="\d{4}-\d{2}-\d{2}">/i);
    expect(html).toContain('<h1>Heading</h1>');
    expect(html).toContain('[Image: External]');
    expect(html).toContain('@media print');
    expect(html).toContain('break-inside: avoid');
    expect(html).not.toMatch(/<script|<img|<link|@import|https?:\/\//i);
  });

  it('renders plain text literally and gives exports useful filenames', () => {
    const html = buildStandaloneHtmlDocument({ title: 'Report', path: 'report.txt', kind: 'text', content: '<b>literal</b>\nLine two' });
    expect(html).toContain('<pre>&lt;b&gt;literal&lt;/b&gt;\nLine two</pre>');
    expect(exportFilenameFor('folder/Årsrapport.v2.md', '.html')).toBe('Årsrapport.v2.html');
    expect(exportFilenameFor('folder\\CON.txt', 'html')).toBe('_CON.html');
    expect(exportFilenameFor('folder/trouble:<name>?.md', 'html')).toBe('trouble__name__.html');
    expect(exportFilenameFor('folder/.env', 'html')).toBe('env.html');
    expect(exportFilenameFor('../', 'html')).toBe('document.html');
    expect(exportFilenameFor('', 'html')).toBe('document.html');
  });
});

describe('workspace images', () => {
  const localUrl = (src: string) => `/files/${src}`;
  const image = (name: string) => `<img src="${name}" alt="${name}">`;
  const batch = (...names: string[]) => names.map(image).join('');
  const png = (body: Uint8Array<ArrayBuffer>) => new Response(body, { headers: { 'content-type': 'image/png' } });

  it('aborts an in-flight image fetch and skips subsequent images', async () => {
    vi.stubGlobal('location', new URL('https://workspace.test/'));
    const operation = new AbortController();
    const response = Promise.withResolvers<Response>();
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(png(Uint8Array.of(1)));
    fetchFn.mockImplementationOnce((_url, options) => {
      options?.signal?.addEventListener('abort', () => response.reject(options.signal?.reason), { once: true });
      return response.promise;
    });
    const result = inlineLocalImages(batch('first.png', 'next.png'), localUrl, fetchFn, operation.signal)
      .catch((error: unknown) => error);
    operation.abort();
    response.resolve(png(Uint8Array.of(1)));
    const outcome = await result;
    expect(fetchFn.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(fetchFn).toHaveBeenCalledOnce();
    expect(outcome).toMatchObject({ name: 'AbortError' });
  });

  it('embeds small raster images and turns 404s, failed fetches, SVGs and external URLs into text', async () => {
    vi.stubGlobal('location', new URL('https://workspace.test/'));
    const fetchFn = vi.fn(async (url: string) => {
      if (url.endsWith('ok.png')) return png(Uint8Array.of(1, 2, 3));
      if (url.endsWith('error.png')) throw new Error('offline');
      if (url.endsWith('missing.png')) return new Response('missing', { status: 404 });
      return new Response('invalid', { headers: { 'content-type': url.endsWith('.svg') ? 'image/svg+xml' : 'text/html' } });
    });
    const output = await inlineLocalImages(
      batch('ok.png', 'file.svg', 'not-an-image', 'missing.png', 'error.png', 'remote.png'),
      src => src === 'remote.png' ? 'https://other.test/remote.png' : localUrl(src),
      fetchFn,
    );
    expect(output).toContain('<img src="data:image/png;base64,AQID" alt="ok.png">');
    for (const name of ['file.svg', 'not-an-image', 'missing.png', 'error.png', 'remote.png']) {
      expect(output).toContain(`[Image: ${name}]`);
    }
    expect(fetchFn).toHaveBeenCalledTimes(5);
    expect(fetchFn).toHaveBeenCalledWith('https://workspace.test/files/ok.png', expect.objectContaining({
      mode: 'same-origin', redirect: 'error',
    }));
  });

  it('cancels an oversized streaming response and limits the total embedded bytes to 8 MiB', async () => {
    vi.stubGlobal('location', new URL('https://workspace.test/'));
    const limit = 2 * 1024 * 1024;
    const cancel = vi.fn();
    const fetchFn = vi.fn(async (url: string) => url.endsWith('large')
      ? new Response(new ReadableStream({
        start: (controller) => controller.enqueue(new Uint8Array(limit + 1)),
        cancel,
      }), { headers: { 'content-type': 'image/png' } })
      : png(new Uint8Array(limit)));
    const output = await inlineLocalImages(batch('large', 'one', 'two', 'three', 'four', 'five'), localUrl, fetchFn);
    expect(cancel).toHaveBeenCalledOnce();
    expect(output.match(/data:image\/png;base64,/g)).toHaveLength(4);
    expect(output).toContain('[Image: large]');
    expect(output).toContain('[Image: five]');
    expect(fetchFn).toHaveBeenCalledTimes(5);
  });
});

describe('clipboard and downloads', () => {
  it('writes rich HTML and readable plain text in a single ClipboardItem', async () => {
    const write = vi.fn().mockResolvedValue(undefined);
    const item = vi.fn(function (this: { data: unknown }, data) { this.data = data; });
    vi.stubGlobal('ClipboardItem', item);
    vi.stubGlobal('navigator', { clipboard: { write } });

    expect(await copyFormattedDocument({ kind: 'markdown', content: '# Heading\n\n**Bold**' }))
      .toEqual({ ok: true, mode: 'formatted', message: 'Copied formatted' });
    const data = item.mock.calls[0][0] as Record<string, Blob>;
    expect(Object.keys(data)).toEqual(['text/html', 'text/plain']);
    expect(await data['text/html'].text()).toMatch(/<h1 style="[^"]+">Heading<\/h1>[\s\S]*<strong>Bold<\/strong>/);
    expect(await data['text/plain'].text()).toMatch(/^Heading\n+Bold$/);
    expect(write).toHaveBeenCalledWith([item.mock.instances[0]]);
  });

  it.each(['missing item', 'bad item', 'write unavailable', 'write rejected'])('falls back accurately when rich copy fails: %s', async (failure) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const write = vi.fn().mockRejectedValue(new Error('Permission denied'));
    vi.stubGlobal('ClipboardItem', failure === 'missing item' ? undefined : function () {
      if (failure === 'bad item') throw new Error('ClipboardItem refused the data');
    });
    vi.stubGlobal('navigator', { clipboard: { writeText, write: failure === 'write unavailable' ? undefined : write } });
    expect(await copyFormattedDocument({ kind: 'text', content: '  Plain text\n' }))
      .toEqual({ ok: true, mode: 'plain', message: 'Copied plain text' });
    expect(writeText).toHaveBeenCalledWith('  Plain text\n');
  });

  it('reports failure if neither clipboard route works', async () => {
    vi.stubGlobal('ClipboardItem', undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('Permission denied')) } });
    expect(await copyFormattedDocument({ kind: 'text', content: 'Report' }))
      .toEqual({ ok: false, mode: 'plain', message: 'Could not copy document' });
  });

  it('downloads the HTML blob and revokes its temporary URL', () => {
    vi.useFakeTimers();
    const link = { href: '', download: '', click: vi.fn(), remove: vi.fn() };
    const append = vi.fn();
    vi.stubGlobal('document', { createElement: () => link, body: { append } });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:mock');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    downloadStandaloneHtml('notes.html', '<!doctype html>');
    expect(link.download).toBe('notes.html');
    expect(link.href).toBe('blob:mock');
    expect(append).toHaveBeenCalledWith(link);
    expect(link.click).toHaveBeenCalledOnce();
    expect(link.remove).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:mock');
  });
});

describe('printing', () => {
  const clean = '<html><head><title>Report</title></head><body><h1>Report</h1></body></html>';

  function installPrintFrame() {
    vi.useFakeTimers();
    const printWindow = Object.assign(new EventTarget(), { print: vi.fn() });
    const frame = Object.assign(new EventTarget(), {
      contentWindow: printWindow, setAttribute: vi.fn(), remove: vi.fn(), style: { cssText: '' }, srcdoc: '',
    });
    vi.stubGlobal('document', { createElement: vi.fn(() => frame), body: { append: vi.fn() } });
    return frame;
  }

  it('does not mount an iframe when already aborted', async () => {
    const frame = installPrintFrame();
    const result = printStandaloneHtml(clean, { signal: AbortSignal.abort() });
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ ok: false });
    expect(document.body.append).not.toHaveBeenCalled();
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
  });

  it('immediately removes an aborted iframe and ignores a late load', async () => {
    const frame = installPrintFrame();
    const operation = new AbortController();
    const result = printStandaloneHtml(clean, { signal: operation.signal });
    operation.abort();
    expect(frame.remove).toHaveBeenCalledOnce();
    frame.dispatchEvent(new Event('load'));
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
    expect(await result).toEqual({ ok: false });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('replaces a pending print iframe before mounting another', async () => {
    const first = installPrintFrame();
    const pending = printStandaloneHtml(clean);
    const second = installPrintFrame();
    const current = printStandaloneHtml(clean);
    expect(first.remove).toHaveBeenCalledOnce();
    first.dispatchEvent(new Event('load'));
    expect(first.contentWindow.print).not.toHaveBeenCalled();
    expect(await pending).toEqual({ ok: false });
    second.dispatchEvent(new Event('load'));
    second.contentWindow.dispatchEvent(new Event('afterprint'));
    expect(await current).toEqual({ ok: true });
  });

  it.each([
    ['<html title="<head>"><body><p>Hi</p></body></html>', 'html'],
    ['<html><head dir="ltr"></head><body><p title="<head>">Hi</p></body></html>', 'p'],
  ])('adds CSP and print styles to the actual head of %s', async (html, titledTag) => {
    const frame = installPrintFrame();
    const result = printStandaloneHtml(html);
    // Let the frame settle before making assertions, even on regression.
    await vi.runAllTimersAsync();
    await result;
    const root = parse(frame.srcdoc).childNodes.find(node => 'tagName' in node && node.tagName === 'html');
    if (!root || !('tagName' in root)) throw new Error('Missing html element');
    const head = root.childNodes.find(node => 'tagName' in node && node.tagName === 'head');
    const body = root.childNodes.find(node => 'tagName' in node && node.tagName === 'body');
    if (!head || !('tagName' in head) || !body || !('tagName' in body)) throw new Error('Missing head or body element');
    expect(head.childNodes).toEqual(expect.arrayContaining([
      expect.objectContaining({ tagName: 'meta', attrs: expect.arrayContaining([
        { name: 'http-equiv', value: 'Content-Security-Policy' },
        { name: 'content', value: expect.stringContaining('img-src data:') },
      ]) }),
      expect.objectContaining({ tagName: 'style', childNodes: expect.arrayContaining([
        expect.objectContaining({ value: expect.stringContaining('@media print') }),
      ]) }),
    ]));
    const titled = titledTag === 'html' ? root : body.childNodes.find(node => 'tagName' in node && node.tagName === 'p');
    expect(titled).toMatchObject({ attrs: expect.arrayContaining([{ name: 'title', value: '<head>' }]) });
  });

  it('keeps embedded raster images and replaces remote print images with placeholders', async () => {
    const frame = installPrintFrame();
    const result = printStandaloneHtml('<img src="data:image/png;base64,AQID"><img src="https://example.com/image.png" alt="Remote">');
    await vi.runAllTimersAsync();
    await result;
    expect(frame.srcdoc).toContain('<img src="data:image/png;base64,AQID">[Image: Remote]');
    expect(frame.srcdoc).not.toContain('https://example.com/image.png');
  });

  it.each([true, false])('waits for load and cleans up afterprint (synchronous=%s)', async (sync) => {
    const frame = installPrintFrame();
    vi.mocked(DOMPurify.sanitize).mockReturnValueOnce(clean);
    const afterPrint = () => frame.contentWindow.dispatchEvent(new Event('afterprint'));
    if (sync) frame.contentWindow.print.mockImplementation(afterPrint);
    const html = '<script>untrusted()</script><h1>Report</h1>';
    const result = printStandaloneHtml(html);
    expect(frame.setAttribute).toHaveBeenCalledWith('sandbox', 'allow-modals allow-same-origin');
    expect(frame.srcdoc).toContain('@media print');
    expect(frame.srcdoc).not.toContain('<script>');
    expect(DOMPurify.sanitize).toHaveBeenCalledWith(html, expect.objectContaining({ WHOLE_DOCUMENT: true }));
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
    frame.dispatchEvent(new Event('load'));
    expect(frame.contentWindow.print).toHaveBeenCalledOnce();
    if (!sync) {
      expect(frame.remove).not.toHaveBeenCalled();
      afterPrint();
    }
    expect(await result).toEqual({ ok: true });
    expect(frame.remove).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('removes the frame if afterprint is missing', async () => {
    const frame = installPrintFrame();
    const result = printStandaloneHtml(clean);
    frame.dispatchEvent(new Event('load'));
    await vi.runAllTimersAsync();
    expect(await result).toEqual({ ok: true });
    expect(frame.remove).toHaveBeenCalledOnce();
  });

  it('removes the frame on a failed or missing print-window load', async () => {
    const frame = installPrintFrame();
    const result = printStandaloneHtml(clean);
    await vi.runAllTimersAsync();
    expect(frame.contentWindow.print).not.toHaveBeenCalled();
    expect(await result).toEqual({ ok: false, message: 'Could not open print dialog' });
    expect(frame.remove).toHaveBeenCalledOnce();
  });
});
