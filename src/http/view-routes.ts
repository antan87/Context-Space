import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Hono, Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { DocumentScopeInputError, resolveDocumentRoot } from '../core/workspace/document-scope.js';
import {
  computeFileEtag,
  createFileByteStream,
  defaultViewTokenStore,
  isSegmentsAllowedInScope,
  issueWorkspaceViewLink,
  matchesIfNoneMatch,
  openScopedViewFile,
  parseSingleByteRange,
  parseViewRequestPath,
  viewMimeType,
  ViewLinkInputError,
  ViewNotFoundError,
  type OpenScopedFileResult,
  type ViewTokenStore,
} from '../core/documents/workspace-file-stream.js';

import {
  WIREFRAME_ANNOTATE_CANCELLED_TYPE,
  WIREFRAME_ELEMENT_PICKED_TYPE,
  WIREFRAME_ESCAPE_MESSAGE,
  WIREFRAME_SET_ANNOTATE_TYPE,
  WIREFRAME_SET_FIT_TYPE,
} from '../shared/wireframe-protocol.js';

/**
 * What the trusted page's frame sends the app when Escape is pressed in it.
 * Must match the message in gui/src/features/work-guidance/previewPolicy.ts.
 */
export const ESCAPE_MESSAGE = WIREFRAME_ESCAPE_MESSAGE;

/**
 * Injected into HTML documents served inside an iframe to fit wider pages, relay Escape,
 * toggle fit mode, and support interactive element-picker annotations sent back to the host.
 */
export const FIT_SCRIPT = `(function(){var frame=0,fitEnabled=true,annotating=false,hl=null,hlLabel=null,prevCursor='',seen=new WeakSet(),watcher=window.ResizeObserver?new ResizeObserver(later):null;function watch(el){if(watcher&&!seen.has(el)){seen.add(el);watcher.observe(el)}}function fit(){var body=document.body,root=document.documentElement;if(!body)return;watch(root);watch(body);for(var i=0;i<body.children.length&&i<40;i++)watch(body.children[i]);body.style.zoom='';if(!fitEnabled)return;var room=root.clientWidth,wide=Math.max(root.scrollWidth,body.scrollWidth);if(room>0&&wide>room+1)body.style.zoom=String(Math.max(0.5,room/wide))}function later(){cancelAnimationFrame(frame);frame=requestAnimationFrame(fit)}function ensureHl(){if(hl)return hl;hl=document.createElement('div');hl.setAttribute('data-cs-wireframe-hl','1');hl.style.cssText='position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #0966d3;background:rgba(9,102,211,0.12);border-radius:4px;box-sizing:border-box;display:none';hlLabel=document.createElement('div');hlLabel.style.cssText='position:absolute;top:-22px;left:-2px;background:#0966d3;color:#fff;font:500 11px/16px ui-monospace,SFMono-Regular,Menlo,monospace;padding:2px 6px;border-radius:4px;white-space:nowrap;max-width:260px;overflow:hidden;text-overflow:ellipsis';hl.appendChild(hlLabel);(document.body||document.documentElement).appendChild(hl);return hl}function hideHl(){if(hl)hl.style.display='none'}function segOf(el){var tag=(el.tagName||'el').toLowerCase();if(el.id&&/^[A-Za-z_][\\w-]*$/.test(el.id))return'#'+el.id;var cls=(typeof el.className==='string'?el.className:'').trim().split(/\\s+/).filter(function(c){return c&&/^[A-Za-z_][\\w-]*$/.test(c)&&c.indexOf('cs-wireframe')===-1}).slice(0,2);var out=tag+(cls.length?'.'+cls.join('.'):'');var p=el.parentElement;if(!cls.length&&p){var sibs=[];for(var i=0;i<p.children.length;i++){if(p.children[i].tagName===el.tagName)sibs.push(p.children[i])}if(sibs.length>1)out+=':nth-of-type('+(sibs.indexOf(el)+1)+')'}return out}function selOf(el){var parts=[],cur=el,depth=0;while(cur&&cur.nodeType===1&&depth<3){var s=segOf(cur);parts.unshift(s);if(s.charAt(0)==='#')break;if(cur===document.body||cur===document.documentElement)break;cur=cur.parentElement;depth++}return parts.join(' > ').slice(0,180)}function pickTarget(t){if(!t||t.nodeType!==1)return null;if(hl&&(t===hl||hl.contains(t)))return null;return t}function textOf(el){var raw=(el.getAttribute('aria-label')||el.getAttribute('placeholder')||el.innerText||el.textContent||'');return String(raw).replace(/\\s+/g,' ').trim().slice(0,160)}function setAnnotate(on){var next=Boolean(on);if(next===annotating)return;annotating=next;if(next){prevCursor=document.documentElement.style.cursor||'';document.documentElement.style.cursor='crosshair';ensureHl()}else{document.documentElement.style.cursor=prevCursor;hideHl()}}addEventListener('resize',later);addEventListener('load',later,true);document.addEventListener('DOMContentLoaded',later);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(later);[150,600,1800].forEach(function(ms){setTimeout(later,ms)});addEventListener('message',function(e){var d=e.data;if(!d||typeof d!=='object')return;if(d.type==='${WIREFRAME_SET_FIT_TYPE}'){fitEnabled=Boolean(d.enabled);if(!fitEnabled&&document.body){cancelAnimationFrame(frame);document.body.style.zoom=''}else{later()}}else if(d.type==='${WIREFRAME_SET_ANNOTATE_TYPE}'){setAnnotate(d.enabled)}});document.addEventListener('mousemove',function(e){if(!annotating)return;var t=pickTarget(e.target);if(!t){hideHl();return}var r=t.getBoundingClientRect(),box=ensureHl();box.style.display='block';box.style.left=r.left+'px';box.style.top=r.top+'px';box.style.width=r.width+'px';box.style.height=r.height+'px';hlLabel.textContent=selOf(t);hlLabel.style.top=r.top<24?'2px':'-22px'},true);document.addEventListener('click',function(e){if(!annotating)return;var t=pickTarget(e.target);if(!t)return;e.preventDefault();e.stopPropagation();e.stopImmediatePropagation();var r=t.getBoundingClientRect(),sel=selOf(t),tag=(t.tagName||'element').toLowerCase(),txt=textOf(t);setAnnotate(false);parent.postMessage({type:'${WIREFRAME_ELEMENT_PICKED_TYPE}',selector:sel,tag:tag,text:txt,rect:{x:Math.round(r.left),y:Math.round(r.top),width:Math.round(r.width),height:Math.round(r.height)}},'*')},true);addEventListener('keydown',function(event){if(event.key==='Escape'&&annotating){event.preventDefault();event.stopPropagation();event.stopImmediatePropagation();setAnnotate(false);parent.postMessage({type:'${WIREFRAME_ANNOTATE_CANCELLED_TYPE}'},'*')}},true);addEventListener('keydown',function(event){if(event.key==='Escape'&&!annotating&&!event.defaultPrevented)parent.postMessage('${ESCAPE_MESSAGE}','*')})})()`;

/**
 * For a page that runs in the chat as soon as an agent wrote it. It may use the files under its own link (`files`, an address
 * that ends in /), and nothing else of the app or the internet: no request leaves it, and it opens no window. The app's frame
 * around it keeps it from going to another address (lockedFrame in LivePage.tsx).
 */
export const lockedPolicy = (files: string): string => [
  'sandbox allow-scripts', "default-src 'none'", `script-src ${files} 'unsafe-inline' 'unsafe-eval'`, `style-src ${files} 'unsafe-inline'`,
  `img-src ${files} data: blob:`, `font-src ${files} data:`, `media-src ${files} data: blob:`, "connect-src 'none'", "form-action 'none'", "base-uri 'none'",
].join('; ');

/**
 * Finds the byte offset where FIT_SCRIPT should be injected.
 * Preferring, in order:
 * 1. end of `<head ...>` tag
 * 2. end of `<html ...>` tag
 * 3. end of `<!doctype ...>` tag
 * 4. 0
 * Input string must be decoded using 'latin1' so that character indices correspond exactly to byte offsets.
 */
export function findInsertOffset(latin1Text: string): number {
  const headMatch = latin1Text.match(/<head\b[^>]*>/i);
  if (headMatch && headMatch.index !== undefined) {
    return headMatch.index + headMatch[0].length;
  }
  const htmlMatch = latin1Text.match(/<html\b[^>]*>/i);
  if (htmlMatch && htmlMatch.index !== undefined) {
    return htmlMatch.index + htmlMatch[0].length;
  }
  const doctypeMatch = latin1Text.match(/<!doctype\b[^>]*>/i);
  if (doctypeMatch && doctypeMatch.index !== undefined) {
    return doctypeMatch.index + doctypeMatch[0].length;
  }
  return 0;
}

/**
 * Formats Content-Disposition header with an ASCII fallback and RFC 5987/6266 UTF-8 filename*.
 * Non-ASCII characters, double quotes, and backslashes are replaced by '_' in the fallback filename.
 */
export function formatContentDisposition(fileName: string): string {
  const asciiFallback = fileName.replace(/[^\x20-\x7E]|["\\]/g, '_');
  const encoded = encodeURIComponent(fileName);
  return `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encoded}`;
}

/**
 * Creates a stream that injects FIT_SCRIPT into HTML responses right after <head> or <html>.
 * Scans only up to 64 KB, then passes all subsequent chunks directly with zero overhead.
 */
export function createHtmlRelayStream(
  sourceStream: ReadableStream<Uint8Array>,
  scriptContent: string = FIT_SCRIPT,
): ReadableStream<Uint8Array> {
  const scriptTag = `<script>${scriptContent}</script>`;
  const scriptBytes = Buffer.from(scriptTag, 'utf-8');
  let injected = false;
  let bufferedChunks: Uint8Array[] = [];
  let bufferedLen = 0;
  const MAX_HEAD_SCAN_BYTES = 64 * 1024;

  const reader = sourceStream.getReader();

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (injected) {
        const { value, done } = await reader.read();
        if (done) {
          controller.close();
        } else {
          controller.enqueue(value);
        }
        return;
      }

      while (!injected) {
        const { value, done } = await reader.read();
        if (done) {
          const combined = Buffer.concat(bufferedChunks);
          const latin1 = combined.toString('latin1');
          const insertPos = findInsertOffset(latin1);
          controller.enqueue(
            Buffer.concat([
              combined.subarray(0, insertPos),
              scriptBytes,
              combined.subarray(insertPos),
            ]),
          );
          injected = true;
          controller.close();
          return;
        }

        bufferedChunks.push(value);
        bufferedLen += value.length;

        const combined = Buffer.concat(bufferedChunks);
        const latin1 = combined.toString('latin1');
        const headMatch = latin1.match(/<head\b[^>]*>/i);
        if (headMatch && headMatch.index !== undefined) {
          const insertPos = headMatch.index + headMatch[0].length;
          const headChunk = Buffer.concat([
            combined.subarray(0, insertPos),
            scriptBytes,
          ]);
          controller.enqueue(headChunk);
          const rest = combined.subarray(insertPos);
          if (rest.length > 0) {
            controller.enqueue(rest);
          }
          bufferedChunks = [];
          injected = true;
          return;
        }

        if (bufferedLen >= MAX_HEAD_SCAN_BYTES) {
          const insertPos = findInsertOffset(latin1);
          controller.enqueue(
            Buffer.concat([
              combined.subarray(0, insertPos),
              scriptBytes,
              combined.subarray(insertPos),
            ]),
          );
          bufferedChunks = [];
          injected = true;
          return;
        }
      }
    },
    async cancel(reason) {
      await reader.cancel(reason);
    },
  });
}

/**
 * Validates that the Host header corresponds to loopback/localhost only.
 * Rejects external DNS hostnames like evil.test, arbitrary IPs, or unbracketed IPv6.
 */
export function isAllowedLocalHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return true;
  const trimmed = hostHeader.trim();
  if (!trimmed) return true;

  let hostname = trimmed;
  if (trimmed.startsWith('[')) {
    const closeIndex = trimmed.indexOf(']');
    if (closeIndex === -1) return false;
    hostname = trimmed.slice(1, closeIndex);
    const rest = trimmed.slice(closeIndex + 1);
    if (rest && !/^:\d+$/.test(rest)) return false;
  } else {
    const colonCount = (trimmed.match(/:/g) || []).length;
    if (colonCount > 1) return false;
    if (colonCount === 1) {
      hostname = trimmed.split(':')[0]!;
    }
  }

  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

function isLocalHostname(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/**
 * Guards mutating view endpoints against cross-site requests.
 * Rejects Sec-Fetch-Site: cross-site and non-local Origin/Referer headers (including Origin: null).
 */
export function isTrustedSameOriginPost(c: Context): boolean {
  const secFetchSite = c.req.header('sec-fetch-site');
  if (secFetchSite === 'cross-site') {
    return false;
  }

  const origin = c.req.header('origin');
  if (origin !== undefined) {
    try {
      const parsed = new URL(origin);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (!isLocalHostname(parsed.hostname)) return false;
    } catch {
      return false;
    }
  }

  const referer = c.req.header('referer');
  if (referer !== undefined) {
    try {
      const parsed = new URL(referer);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
      if (!isLocalHostname(parsed.hostname)) return false;
    } catch {
      return false;
    }
  }

  return true;
}

async function isSameFolder(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all([one, other].map((folder) => fs.realpath(folder).catch(() => null)));
  return first !== null && first === second;
}

const notFoundResponse = () =>
  new Response('Not Found', {
    status: 404,
    headers: {
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    },
  });

export function registerViewRoutes(
  app: Hono,
  resolveWorkspace: (id: string) => Promise<string | null>,
  options?: { store?: ViewTokenStore }
): void {
  const store = options?.store ?? defaultViewTokenStore;

  // 1. Same-origin view link generation endpoint
  const bounded = bodyLimit({ maxSize: 16_000 });
  const viewLinkBodySchema = z
    .object({
      // As it is: a file name can begin or end with a space, and without it another file could open.
      name: z.string().min(1).max(1024),
      repo: z.string().optional(),
      locked: z.boolean().optional(),
    })
    .strict();

  app.post('/api/workspace/:id/documents/view-link', bounded, async (c) => {
    if (!isAllowedLocalHost(c.req.header('host'))) {
      return c.json({ error: 'Forbidden: invalid Host header.' }, 403);
    }

    if (!isTrustedSameOriginPost(c)) {
      return c.json({ error: 'Forbidden cross-site request.' }, 403);
    }

    let parsedBody: z.infer<typeof viewLinkBodySchema>;
    try {
      const raw = await c.req.json();
      parsedBody = viewLinkBodySchema.parse(raw);
    } catch (err) {
      const message =
        err instanceof z.ZodError
          ? err.issues[0]?.message ?? 'Invalid request body.'
          : 'Invalid request body.';
      return c.json({ error: message }, 400);
    }

    const id = c.req.param('id');
    const root = await resolveWorkspace(id);
    if (!root) {
      return c.json({ error: 'Workspace not found.' }, 404);
    }

    try {
      const documentRoot = await resolveDocumentRoot(root, parsedBody.repo);
      // The chat takes the repository from the first folder of a path in the workspace. A folder can have the name of a
      // repository that is somewhere else, and then this would run another file than the one the agent wrote.
      if (parsedBody.locked && parsedBody.repo && !await isSameFolder(path.join(root, parsedBody.repo), documentRoot)) {
        return c.json({ error: 'This folder is not the repository of that name.' }, 400);
      }
      const result = await issueWorkspaceViewLink({
        workspaceId: id,
        workspaceRoot: root,
        documentRoot,
        name: parsedBody.name,
        locked: parsedBody.locked,
        store,
      });
      return c.json(result, 200);
    } catch (err) {
      if (err instanceof z.ZodError || err instanceof ViewLinkInputError || err instanceof DocumentScopeInputError) {
        return c.json({ error: err.message }, 400);
      }
      if (err instanceof ViewNotFoundError) {
        return c.json({ error: 'Document not found.' }, 404);
      }
      return c.json({ error: 'Could not create view link.' }, 500);
    }
  });

  // 2. Read-only streaming /view and /view/* route
  const handleViewRequest = async (c: Context) => {
    if (!isAllowedLocalHost(c.req.header('host'))) {
      return new Response('Forbidden: invalid Host header', {
        status: 403,
        headers: { 'X-Content-Type-Options': 'nosniff' },
      });
    }

    if (c.req.method !== 'GET' && c.req.method !== 'HEAD') {
      return new Response('Method Not Allowed', {
        status: 405,
        headers: {
          Allow: 'GET, HEAD',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }

    const incomingUrl = (c.env as { incoming?: { url?: string } } | undefined)?.incoming?.url;
    const rawTarget =
      typeof incomingUrl === 'string' && incomingUrl.startsWith('/')
        ? incomingUrl.split(/[?#]/)[0]!
        : c.req.url.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*/, '').split(/[?#]/)[0]!;

    const parsed = parseViewRequestPath(rawTarget);
    if (!parsed) return notFoundResponse();

    const entry = store.get(parsed.token);
    if (!entry) return notFoundResponse();

    if (!isSegmentsAllowedInScope(parsed.segments, entry)) return notFoundResponse();

    const fileName = parsed.segments[parsed.segments.length - 1]!;
    const mime = viewMimeType(fileName);
    if (!mime) return notFoundResponse();

    let opened: OpenScopedFileResult;
    try {
      opened = await openScopedViewFile(entry.workspaceRoot, parsed.segments);
    } catch (err) {
      if (err instanceof ViewNotFoundError) {
        return notFoundResponse();
      }
      return new Response('Internal Server Error', {
        status: 500,
        headers: { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' },
      });
    }

    let handedToStream = false;
    try {
      const etag = computeFileEtag(opened.size, opened.mtimeNs);
      const isHtml = mime.startsWith('text/html');
      const commonHeaders: Record<string, string> = {
        'Content-Security-Policy': entry.locked ? lockedPolicy(new URL(`/view/${parsed.token}/`, c.req.url).href) : 'sandbox allow-scripts allow-forms allow-modals allow-popups',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-cache',
        ETag: etag,
        'Accept-Ranges': 'bytes',
        'Access-Control-Allow-Origin': '*',
        ...(isHtml ? { Vary: 'Sec-Fetch-Dest' } : {}),
      };

      if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
        return new Response(null, {
          status: 304,
          headers: commonHeaders,
        });
      }

      const rangeHeader = c.req.header('range');
      if (rangeHeader) {
        const range = parseSingleByteRange(rangeHeader, opened.size);
        if (range.kind === 'unsatisfiable') {
          return new Response(null, {
            status: 416,
            headers: {
              ...commonHeaders,
              'Content-Range': `bytes */${opened.size}`,
            },
          });
        }
        const start = range.start;
        const end = range.end;
        const contentLength = end - start + 1;
        const isDownload = c.req.query('download') === '1';
        const headers: Record<string, string> = {
          ...commonHeaders,
          'Content-Type': mime,
          'Content-Range': `bytes ${start}-${end}/${opened.size}`,
          'Content-Length': String(contentLength),
          ...(isDownload
            ? { 'Content-Disposition': formatContentDisposition(fileName) }
            : {}),
        };
        if (c.req.method === 'HEAD') {
          return new Response(null, { status: 206, headers });
        }
        handedToStream = true;
        const stream = createFileByteStream(opened.handle, start, end, c.req.raw?.signal);
        return new Response(stream, { status: 206, headers });
      }

      const isIframe = c.req.header('sec-fetch-dest') === 'iframe' || c.req.query('frame') === '1';
      const isDownload = c.req.query('download') === '1';

      const headers: Record<string, string> = {
        ...commonHeaders,
        'Content-Type': mime,
        ...(isDownload
          ? { 'Content-Disposition': formatContentDisposition(fileName) }
          : {}),
      };

      if (!isIframe || !isHtml) {
        headers['Content-Length'] = String(opened.size);
      }

      if (c.req.method === 'HEAD' || opened.size === 0) {
        return new Response(null, { status: 200, headers });
      }

      handedToStream = true;
      const rawStream = createFileByteStream(opened.handle, 0, opened.size - 1, c.req.raw?.signal);
      const stream = isIframe && isHtml ? createHtmlRelayStream(rawStream) : rawStream;
      return new Response(stream, { status: 200, headers });
    } finally {
      if (!handedToStream) {
        await opened.handle.close().catch(() => {});
      }
    }
  };

  app.all('/view', handleViewRequest);
  app.all('/view/*', handleViewRequest);
}
