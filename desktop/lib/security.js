/**
 * Pure renderer-origin and IPC-sender checks used by the Electron main
 * process. Keep these independent from Electron so hostile URL cases can be
 * tested without launching a window.
 */

export function exactLocalOrigin(port) {
  return `http://localhost:${String(port)}`;
}

export function isExactLocalOrigin(candidate, port) {
  if (!Number.isInteger(Number(port)) || Number(port) <= 0 || Number(port) > 65535) return false;
  try {
    const url = new URL(String(candidate));
    if (url.protocol !== 'http:' || url.hostname !== 'localhost' || url.username || url.password) return false;
    return url.origin === exactLocalOrigin(port);
  } catch {
    return false;
  }
}

export function isTrustedIpcEvent(event, mainWindow, assignedPort) {
  const webContents = mainWindow?.webContents;
  if (!webContents || !event || event.sender !== webContents) return false;
  if (!event.senderFrame || event.senderFrame !== webContents.mainFrame) return false;
  return isExactLocalOrigin(event.senderFrame.url, assignedPort);
}

/**
 * The renderer is a single-page app served from `/`; in-app routes live in the
 * hash. Any other path on the local origin is not part of the app, and loading
 * it strands the window (the desktop app has no back button).
 */
export function isAppShellNavigation(candidate, port) {
  if (!isExactLocalOrigin(candidate, port)) return false;
  const { pathname } = new URL(String(candidate));
  return pathname === '/' || pathname === '/index.html';
}

/**
 * Validates whether a local URL is an explicit document preview meant to render
 * in the user's external browser (`/api/workspace/:id/documents/file?open=1` or
 * a scoped read-only `/view/<token>/<path>` link).
 */
export function isDocumentBrowserOpenUrl(candidate, assignedPort) {
  if (!Number.isInteger(Number(assignedPort)) || Number(assignedPort) <= 0 || Number(assignedPort) > 65535) return false;
  try {
    const url = new URL(String(candidate));
    if (url.protocol !== 'http:' || url.hostname !== 'localhost' || url.username || url.password) return false;
    if (url.origin !== exactLocalOrigin(assignedPort)) return false;
    if (/^\/api\/workspace\/[^/]+\/documents\/file$/.test(url.pathname)) {
      return url.searchParams.get('open') === '1';
    }
    if (!url.pathname.startsWith('/view/')) return false;
    if (url.searchParams.get('download') === '1') return false;
    const remainder = url.pathname.slice('/view/'.length);
    if (remainder.includes('\\') || /%2f|%5c|%00/i.test(remainder)) return false;
    const parts = remainder.split('/');
    if (parts.length < 2) return false;
    const token = parts[0];
    if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return false;
    for (const rawSeg of parts.slice(1)) {
      if (!rawSeg) return false;
      let decoded;
      try {
        decoded = decodeURIComponent(rawSeg);
      } catch {
        return false;
      }
      if (!decoded || decoded === '.' || decoded === '..') return false;
      if (decoded.includes('/') || decoded.includes('\\') || decoded.includes(':') || /[\x00-\x1f\x7f]/.test(decoded)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Whether a parsed URL hostname names this computer. The URL parser already writes 127.1, 0x7f.1 and 2130706433 as
 * 127.0.0.1 and [0:…:1] as [::1]; left are trailing dots (`localhost.`), the unspecified addresses and IPv4 inside
 * IPv6 (`[::ffff:7f00:1]`). Kept in step with `signInPage` in src/agent/AcpCliAdapter.ts, so a sign-in page the chat
 * offers is one this window hands on. A name that resolves here only through DNS is not caught.
 */
function isThisComputer(hostname) {
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // A loop, not /\.+$/: that pattern takes seconds on a host of many dots.
  let end = host.length;
  while (end > 0 && host[end - 1] === '.') end -= 1;
  host = host.slice(0, end);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  // ::ffff:a.b.c.d is kept as two hex groups: 7fxx:xxxx is 127.x.x.x, 0:0 is 0.0.0.0.
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  return mapped !== null && (/^7f[0-9a-f]{2}$/.test(mapped[1]) || (Number.parseInt(mapped[1], 16) === 0 && Number.parseInt(mapped[2], 16) === 0));
}

/**
 * Web and mail links a user clicks in rendered content open in the system
 * handler, never inside the app window. Local-network and credentialed URLs
 * are refused so a link cannot reach the dashboard server or smuggle secrets,
 * except explicit local document preview URLs opened with `open=1`.
 */
export function externalLinkTarget(candidate, assignedPort) {
  try {
    const url = new URL(String(candidate));
    if (url.protocol === 'mailto:') return url.href;
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.username || url.password) return null;
    if (isThisComputer(url.hostname)) {
      if (assignedPort !== undefined && isDocumentBrowserOpenUrl(url.href, assignedPort)) {
        return url.href;
      }
      return null;
    }
    return url.href;
  } catch {
    return null;
  }
}
