/**
 * Pure URL, bounds, and partition security helpers for the Electron in-app Browser panel.
 * Kept free of Electron imports so hostile navigation cases can be unit-tested directly.
 */

export const BROWSER_PARTITION = 'persist:contextspace-browser';

function isValidPort(port) {
  const num = Number(port);
  return Number.isInteger(num) && num > 0 && num <= 65535;
}

export function isThisComputer(hostname) {
  let host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  let end = host.length;
  while (end > 0 && host[end - 1] === '.') end -= 1;
  host = host.slice(0, end);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  return mapped !== null && (/^7f[0-9a-f]{2}$/.test(mapped[1]) || (Number.parseInt(mapped[1], 16) === 0 && Number.parseInt(mapped[2], 16) === 0));
}

function isValidViewPathname(pathname) {
  if (!pathname.startsWith('/view/')) return false;
  const remainder = pathname.slice('/view/'.length);
  if (remainder.includes('\\') || /%2f|%5c|%00/i.test(remainder)) return false;
  const parts = remainder.split('/');
  if (parts.length < 2) return false;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(parts[0])) return false;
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
}

/**
 * Checks whether an already-formed URL may be loaded inside the isolated in-app browser.
 * On ContextSpace's own assigned port (any loopback spelling), ONLY scoped `/view/<token>/<path>`
 * links are permitted — `/api/*`, `/`, and shell pages remain blocked.
 */
export function isAllowedBrowserNavigation(candidate, assignedPort) {
  if (typeof candidate !== 'string' || !candidate.trim()) return false;
  if (/[\x00-\x1f\x7f]/.test(candidate)) return false;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return false;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;

  if (isThisComputer(url.hostname) && isValidPort(assignedPort)) {
    const effectivePort = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
    if (effectivePort === Number(assignedPort)) {
      return url.protocol === 'http:' && isValidViewPathname(url.pathname);
    }
  }
  return true;
}

/**
 * Normalizes user address-bar input into a safe URL, or returns null when blocked/invalid.
 * Accepts port shorthand (`5173`, `:5173`), `localhost:...`, `/view/<token>/...`, bare domains, or http(s) URLs.
 */
export function normalizeBrowserUrl(rawInput, assignedPort) {
  if (typeof rawInput !== 'string') return null;
  const trimmed = rawInput.trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) return null;

  let candidate;
  if (trimmed.startsWith('/view/')) {
    if (!isValidPort(assignedPort)) return null;
    candidate = `http://localhost:${String(assignedPort)}${trimmed}`;
  } else if (/^:?\d{1,5}(?:[/?#].*)?$/.test(trimmed)) {
    const portMatch = /^:?(\d{1,5})(.*)$/.exec(trimmed);
    const port = Number(portMatch[1]);
    if (!isValidPort(port)) return null;
    candidate = `http://localhost:${port}${portMatch[2] || '/'}`;
  } else if (/^(?:localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(?::\d{1,5})?(?:[/?#].*)?$/i.test(trimmed)) {
    candidate = `http://${trimmed}`;
  } else if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    if (!/^https?:\/\//i.test(trimmed)) return null;
    candidate = trimmed;
  } else if (/^[^\s/]+\.[^\s/]+/.test(trimmed)) {
    candidate = `https://${trimmed}`;
  } else {
    return null;
  }

  if (!isAllowedBrowserNavigation(candidate, assignedPort)) return null;
  return new URL(candidate).href;
}

function clampInt(value, min, max) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function sanitizeBrowserBounds(bounds) {
  if (!bounds || typeof bounds !== 'object') {
    return { x: 0, y: 0, width: 0, height: 0 };
  }
  return {
    x: clampInt(bounds.x, 0, 16384),
    y: clampInt(bounds.y, 0, 16384),
    width: clampInt(bounds.width, 0, 16384),
    height: clampInt(bounds.height, 0, 16384),
  };
}

export function sanitizeViewportWidth(value) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return null;
  return clampInt(num, 1, 16384);
}

export function clampBoundsToWindow(bounds, contentSize) {
  const safe = sanitizeBrowserBounds(bounds);
  const rawW = Array.isArray(contentSize) ? contentSize[0] : contentSize?.width;
  const rawH = Array.isArray(contentSize) ? contentSize[1] : contentSize?.height;
  const contentW = Number(rawW);
  const contentH = Number(rawH);
  if (!Number.isFinite(contentW) || !Number.isFinite(contentH) || contentW <= 0 || contentH <= 0) {
    return safe;
  }
  const maxW = Math.floor(contentW);
  const maxH = Math.floor(contentH);
  const x = Math.max(0, Math.min(safe.x, maxW));
  const y = Math.max(0, Math.min(safe.y, maxH));
  const width = Math.max(0, Math.min(safe.width, maxW - x));
  const height = Math.max(0, Math.min(safe.height, maxH - y));
  return { x, y, width, height };
}

export function computeViewportZoomFactor(visibleWidth, viewportWidth) {
  const vis = Number(visibleWidth);
  const target = Number(viewportWidth);
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(vis) || vis <= 0 || target <= vis) {
    return 1;
  }
  return Math.max(0.25, Math.min(1, vis / target));
}
