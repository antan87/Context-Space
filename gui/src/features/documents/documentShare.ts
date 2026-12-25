import DOMPurify from 'dompurify';
import { parse, parseFragment, serialize, type DefaultTreeAdapterTypes as HtmlTree } from 'parse5';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { API_BASE } from '../../lib/apiBase.js';
import { safeCopyToClipboard } from '../../lib/clipboard.js';
import { clipboardHtmlToText } from '../../lib/pastedText.js';

export type ShareTextKind = 'markdown' | 'text' | 'html';

const sanitizeOptions = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'form', 'style', 'link', 'meta', 'base', 'template', 'audio', 'video', 'source', 'picture'],
  FORBID_ATTR: ['style', 'srcset', 'ping', 'background', 'autofocus', 'loading'],
};

export function sanitizeHtmlForShare(html: string): string {
  return DOMPurify.sanitize(html, sanitizeOptions);
}

const markdownOptions: ComponentProps<typeof ReactMarkdown> = {
  // The reader also hides HTML comments. Skipping raw HTML here keeps the shared
  // markup semantic while preserving literal HTML inside Markdown code spans/blocks.
  skipHtml: true,
  remarkPlugins: [remarkGfm],
  components: {
    // Defer image fetching until export has resolved and checked the workspace path.
    img: ({ src, alt, title }) => createElement('img', { src, alt, title, loading: 'lazy' }),
  },
};

export function renderMarkdownToSanitizedHtml(markdown: string): string {
  return sanitizeHtmlForShare(renderToStaticMarkup(createElement(ReactMarkdown, { ...markdownOptions, children: markdown })));
}

function renderContent(kind: ShareTextKind, content: string): string {
  if (kind === 'markdown') return renderMarkdownToSanitizedHtml(content);
  if (kind === 'text') return renderToStaticMarkup(createElement('pre', null, content));
  return sanitizeHtmlForShare(content);
}

function* elements(node: HtmlTree.ParentNode): Generator<HtmlTree.Element> {
  for (const child of node.childNodes) {
    if ('tagName' in child) {
      yield child;
      yield* elements(child);
    }
  }
}

function attribute(element: HtmlTree.Element, name: string): string {
  return element.attrs.find(attr => attr.name === name)?.value ?? '';
}

function imagePlaceholder(image: HtmlTree.Element): void {
  const parent = image.parentNode;
  if (!parent) return;
  const alt = attribute(image, 'alt');
  parent.childNodes[parent.childNodes.indexOf(image)] = {
    nodeName: '#text', value: alt ? `[Image: ${alt}]` : '[Image unavailable]', parentNode: parent,
  };
}

const imageLimit = 2 * 1024 * 1024;
const totalImageLimit = 8 * 1024 * 1024;
const rasterMimes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const rasterDataUrl = /^data:image\/(?:png|jpeg|gif|webp);base64,[a-z0-9+/]+={0,2}$/i;

function replaceNonEmbeddedImages(node: HtmlTree.ParentNode): void {
  for (const element of elements(node)) {
    if (element.tagName === 'img' && !rasterDataUrl.test(attribute(element, 'src'))) imagePlaceholder(element);
  }
}

function offlineContent(html: string): string {
  const fragment = parseFragment(html);
  replaceNonEmbeddedImages(fragment);
  return serialize(fragment);
}

const standaloneHead = `<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">`;

const documentStyles = `
:root { color-scheme: light; color: rgb(31 35 40); background: white; font: 16px/1.6 system-ui, sans-serif; }
body { max-width: 76ch; margin: 0 auto; padding: 2rem clamp(1rem, 5vw, 3rem); overflow-wrap: anywhere; }
header { color: rgb(81 89 99); border-bottom: 1px solid rgb(208 215 222); padding-bottom: .75rem; margin-bottom: 1.5rem; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; }
h1 { font-size: 2rem; }
a { color: rgb(0 76 153); }
blockquote { border-left: 3px solid rgb(208 215 222); padding-left: 1rem; margin-left: 0; }
pre, code { font-family: ui-monospace, monospace; }
pre { white-space: pre-wrap; padding: .8rem; background: rgb(246 248 250); border: 1px solid rgb(208 215 222); }
img { max-width: 100%; height: auto; }
table { border-collapse: collapse; max-width: 100%; }
td, th { border: 1px solid rgb(208 215 222); padding: .35rem .65rem; }
.task-list-item { list-style: none; }
@page { margin: 16mm; }
@media print {
  body { max-width: none; padding: 0; }
  h1, h2, h3, h4, h5, h6 { break-after: avoid; }
  pre, img, table, tr { break-inside: avoid; }
  pre { background: white; }
}`;

interface StandaloneDocument {
  title: string;
  path: string;
  kind: ShareTextKind;
  content: string;
  /** Rendered HTML returned by inlineLocalImages, when local pictures have been resolved. */
  inlineImages?: string;
}

export function buildStandaloneHtmlDocument({ title, path, kind, content, inlineImages }: StandaloneDocument): string {
  const date = new Date().toISOString().slice(0, 10);
  const titleMarkup = renderToStaticMarkup(createElement('title', null, title));
  const metadata = renderToStaticMarkup(createElement('header', null, path, ' · Exported ', createElement('time', { dateTime: date }, date)));
  const body = offlineContent(inlineImages === undefined ? renderContent(kind, content) : sanitizeHtmlForShare(inlineImages));
  return `<!doctype html>
<html lang="en"><head>${standaloneHead}
${titleMarkup}
<style>${documentStyles}</style></head>
<body>${metadata}<main>${body}</main></body></html>`;
}

async function readRaster(response: Response, limit: number): Promise<{ uri: string; size: number } | null> {
  if (!response.body) return null;
  const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() ?? '';
  if (!response.ok || !rasterMimes.has(mime) || Number(response.headers.get('content-length')) > limit) {
    await response.body.cancel();
    return null;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!size) return null;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const binary: string[] = [];
  for (let start = 0; start < size; start += 16_384) {
    binary.push(String.fromCharCode(...bytes.subarray(start, start + 16_384)));
  }
  return { uri: `data:${mime};base64,${btoa(binary.join(''))}`, size };
}

export async function inlineLocalImages(
  html: string,
  resolveUrl: (src: string) => string | null,
  fetchFn: typeof fetch = fetch,
  operationSignal?: AbortSignal,
): Promise<string> {
  operationSignal?.throwIfAborted();
  const fragment = parseFragment(html);
  let remaining = totalImageLimit;
  const timeout = AbortSignal.timeout(10_000);
  const signal = operationSignal ? AbortSignal.any([operationSignal, timeout]) : timeout;
  for (const image of elements(fragment)) {
    if (image.tagName !== 'img') continue;
    const source = image.attrs.find(attr => attr.name === 'src');
    if (source && remaining && !signal.aborted) {
      try {
        const resolved = resolveUrl(source.value);
        if (resolved) {
          const url = new URL(resolved, location.href);
          const sameOrigin = url.origin === location.origin;
          // Vite uses the explicitly configured backend origin for workspace files.
          const devFile = API_BASE && url.origin === API_BASE && /^\/api\/workspace\/[^/]+\/documents\/file$/.test(url.pathname);
          if ((sameOrigin || devFile) && /^https?:$/.test(url.protocol) && !url.username && !url.password) {
            const response = await fetchFn(url.href, { mode: sameOrigin ? 'same-origin' : 'cors', redirect: 'error', signal });
            const raster = await readRaster(response, Math.min(remaining, imageLimit));
            if (raster) {
              source.value = raster.uri;
              image.attrs = image.attrs.filter(attr => attr.name !== 'srcset' && attr.name !== 'loading');
              remaining -= raster.size;
              continue;
            }
          }
        }
      } catch {
        // A missing, inaccessible or slow picture should never block sharing the document.
      }
    }
    operationSignal?.throwIfAborted();
    imagePlaceholder(image);
  }
  operationSignal?.throwIfAborted();
  return serialize(fragment);
}

const richStyles: Record<string, string> = {
  h1: 'font-size:26px;line-height:1.25;margin:18px 0 8px',
  h2: 'font-size:22px;line-height:1.3;margin:16px 0 8px',
  h3: 'font-size:18px;line-height:1.3;margin:14px 0 6px',
  p: 'margin:0 0 10px',
  pre: 'white-space:pre-wrap;font-family:monospace;padding:10px;border:1px solid rgb(208 215 222)',
  code: 'font-family:monospace',
  blockquote: 'margin:0 0 10px;padding-left:12px;border-left:3px solid rgb(208 215 222)',
  table: 'border-collapse:collapse',
  th: 'border:1px solid rgb(208 215 222);padding:4px 8px',
  td: 'border:1px solid rgb(208 215 222);padding:4px 8px',
};

export async function copyFormattedDocument({ kind, content }: { kind: ShareTextKind; content: string }): Promise<{
  ok: boolean;
  mode: 'formatted' | 'plain';
  message: string;
}> {
  const fragment = parseFragment(renderContent(kind, content));
  for (const element of elements(fragment)) {
    if (element.tagName === 'img') imagePlaceholder(element);
    const style = richStyles[element.tagName];
    if (typeof style === 'string') element.attrs.push({ name: 'style', value: style });
  }
  const body = serialize(fragment);
  const plain = kind === 'text' ? content : clipboardHtmlToText(body);
  try {
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
      const html = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.55">${body}</div>`;
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      })]);
      return { ok: true, mode: 'formatted', message: 'Copied formatted' };
    }
  } catch {
    // Some browsers support ClipboardItem but reject rich clipboard writes.
  }
  const ok = await safeCopyToClipboard(plain);
  return { ok, mode: 'plain', message: ok ? 'Copied plain text' : 'Could not copy document' };
}

export function downloadStandaloneHtml(filename: string, html: string): void {
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  try {
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
    // Give the browser time to consume the Blob URL after the click.
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

let cancelPendingPrint: (() => void) | undefined;

export function printStandaloneHtml(
  html: string,
  { signal }: { signal?: AbortSignal } = {},
): Promise<{ ok: boolean; message?: string }> {
  if (signal?.aborted) return Promise.resolve({ ok: false });
  cancelPendingPrint?.();
  return new Promise(resolve => {
    const frame = document.createElement('iframe');
    frame.title = 'Print document';
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('sandbox', 'allow-modals allow-same-origin');
    frame.tabIndex = -1;
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:800px;height:600px;border:0;pointer-events:none';

    let printWindow: Window | null = null;
    const unavailable = { ok: false, message: 'Could not open print dialog' };
    let timer: ReturnType<typeof setTimeout>;
    let settled = false;
    const cancel = () => finish({ ok: false });
    const afterPrint = () => finish({ ok: true });
    function finish(result: { ok: boolean; message?: string }) {
      if (settled) return;
      settled = true;
      if (cancelPendingPrint === cancel) cancelPendingPrint = undefined;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      frame.removeEventListener('load', onLoad);
      printWindow?.removeEventListener('afterprint', afterPrint);
      frame.remove();
      resolve(result);
    }

    function onLoad() {
      if (settled) return;
      if (signal?.aborted) {
        cancel();
        return;
      }
      clearTimeout(timer);
      printWindow = frame.contentWindow;
      if (!printWindow) {
        finish(unavailable);
        return;
      }
      try {
        printWindow.addEventListener('afterprint', afterPrint, { once: true });
        // Some browsers never dispatch afterprint (including after cancel).
        timer = setTimeout(afterPrint, 60_000);
        printWindow.print();
      } catch {
        finish(unavailable);
      }
    }

    try {
      // Sanitize again at the print boundary and restore only the app-owned styles and CSP.
      const clean = DOMPurify.sanitize(html, { ...sanitizeOptions, WHOLE_DOCUMENT: true });
      // The document parser creates the real head even when the sanitizer omits it.
      const printDocument = parse('<!doctype html>' + clean);
      const root = printDocument.childNodes.find((node): node is HtmlTree.Element => 'tagName' in node && node.tagName === 'html');
      const head = root?.childNodes.find((node): node is HtmlTree.Element => 'tagName' in node && node.tagName === 'head');
      if (!head) {
        finish(unavailable);
        return;
      }
      const trusted = parseFragment(head, `${standaloneHead}<style>${documentStyles}</style>`, {});
      for (const node of trusted.childNodes) node.parentNode = head;
      head.childNodes.unshift(...trusted.childNodes);
      replaceNonEmbeddedImages(printDocument);
      frame.srcdoc = serialize(printDocument);
      if (signal?.aborted) {
        cancel();
        return;
      }
      cancelPendingPrint = cancel;
      signal?.addEventListener('abort', cancel, { once: true });
      frame.addEventListener('load', onLoad, { once: true });
      timer = setTimeout(() => finish(unavailable), 10_000);
      document.body.append(frame);
    } catch {
      finish(unavailable);
    }
  });
}

export function exportFilenameFor(docPath: string, extension: string): string {
  const extensionName = extension.replace(/^\./, '').replace(/[^a-z0-9]/gi, '') || 'html';
  const base = docPath.split(/[\\/]/).filter(Boolean).at(-1)?.trim() ?? '';
  const suffix = base.lastIndexOf('.');
  const stem = (suffix > 0 ? base.slice(0, suffix) : base)
    .replace(/[<>:"|?*\p{Cc}]/gu, '_')
    .replace(/^[. ]+|[. ]+$/g, '') || 'document';
  const safe = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? `_${stem}` : stem;
  return `${Array.from(safe).slice(0, 120).join('').trimEnd()}.${extensionName}`;
}
