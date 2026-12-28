import type { RunningService, ServiceConfig } from '../../../../src/types.js';

export type BrowserViewport = 'fill' | 'desktop' | 'tablet' | 'mobile';

export const BROWSER_VIEWPORT_WIDTHS: Readonly<Record<'desktop' | 'tablet' | 'mobile', number>> = {
  desktop: 1280,
  tablet: 768,
  mobile: 390,
};

export interface BrowserServiceLink {
  name: string;
  port: number;
  url: string;
  running: boolean;
}

export interface RecentBrowserUrl {
  url: string;
  title: string;
  visitedAt: string;
}

const RECENT_STORAGE_KEY = 'ctxspace_browser_recent_v1';
const MAX_RECENT_PER_WORKSPACE = 10;

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535;
}

function isThisComputer(hostname: string): boolean {
  let host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  let end = host.length;
  while (end > 0 && host[end - 1] === '.') end -= 1;
  host = host.slice(0, end);
  if (host === 'localhost' || host.endsWith('.localhost') || host === '0.0.0.0') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true;
  if (!host.includes(':')) return false;
  if (host === '::' || host === '::1') return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(host);
  return mapped !== null && (/^7f[0-9a-f]{2}$/.test(mapped[1]!) || (Number.parseInt(mapped[1]!, 16) === 0 && Number.parseInt(mapped[2]!, 16) === 0));
}

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isValidViewPathname(pathname: string): boolean {
  if (!pathname.startsWith('/view/')) return false;
  const remainder = pathname.slice('/view/'.length);
  if (remainder.includes('\\') || /%2f|%5c|%00/i.test(remainder)) return false;
  const parts = remainder.split('/');
  if (parts.length < 2) return false;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(parts[0]!)) return false;
  for (const rawSeg of parts.slice(1)) {
    if (!rawSeg) return false;
    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSeg);
    } catch {
      return false;
    }
    if (!decoded || decoded === '.' || decoded === '..') return false;
    if (decoded.includes('/') || decoded.includes('\\') || decoded.includes(':') || hasControlChar(decoded)) {
      return false;
    }
  }
  return true;
}

function appPortFromOrigin(appOrigin: string | undefined): number | null {
  if (!appOrigin) return null;
  try {
    const parsed = new URL(appOrigin);
    if (parsed.port) return Number(parsed.port);
    return parsed.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

/**
 * Normalizes a user-typed address bar string into a safe http(s) URL or returns null.
 * On the dashboard's own origin port (across loopback spellings), only `/view/<token>/<path>` is permitted.
 */
export function normalizeAddressInput(raw: string, appOrigin?: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || hasControlChar(trimmed)) return null;

  const effectiveOrigin = appOrigin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
  const appPort = appPortFromOrigin(effectiveOrigin);

  let candidate: string;
  if (trimmed.startsWith('/view/')) {
    if (!effectiveOrigin) return null;
    candidate = `${effectiveOrigin}${trimmed}`;
  } else if (/^:?\d{1,5}(?:[/?#].*)?$/.test(trimmed)) {
    const match = /^:?(\d{1,5})(.*)$/.exec(trimmed)!;
    const port = Number(match[1]);
    if (!isValidPort(port)) return null;
    candidate = `http://localhost:${port}${match[2] || '/'}`;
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

  let url: URL;
  try {
    url = new URL(candidate);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (url.username || url.password) return null;

  if (appPort !== null && isThisComputer(url.hostname)) {
    const targetPort = url.port ? Number(url.port) : (url.protocol === 'https:' ? 443 : 80);
    if (targetPort === appPort) {
      if (url.protocol !== 'http:' || !isValidViewPathname(url.pathname)) return null;
    }
  }

  return url.href;
}

/** True when the URL is a scoped `/view/` page hosted on the dashboard's own origin. */
export function isSameOriginViewUrl(url: string, appOrigin?: string): boolean {
  const effectiveOrigin = appOrigin ?? (typeof window !== 'undefined' ? window.location.origin : undefined);
  if (!effectiveOrigin) return false;
  try {
    const parsed = new URL(url);
    return parsed.origin === effectiveOrigin && isValidViewPathname(parsed.pathname);
  } catch {
    return false;
  }
}

export function isLocalDevUrl(url: string): boolean {
  try {
    return isThisComputer(new URL(url).hostname);
  } catch {
    return false;
  }
}

export function formatBrowserChatCitation(url: string, title?: string): string {
  const cleanTitle = title?.trim();
  if (cleanTitle && cleanTitle !== url) {
    return `Regarding \`${url}\` (${cleanTitle}): `;
  }
  return `Regarding \`${url}\`: `;
}

export function extractServiceUrls(
  services: readonly ServiceConfig[] = [],
  runningState: readonly RunningService[] = [],
): BrowserServiceLink[] {
  const safeServices = Array.isArray(services) ? services : [];
  const safeRunning = Array.isArray(runningState) ? runningState : [];
  const runningNames = new Set(safeRunning.map((entry) => entry.name));
  const seen = new Set<string>();
  const out: BrowserServiceLink[] = [];

  for (const svc of [...safeRunning.map((r) => r.config), ...safeServices]) {
    const port = svc.port;
    if (typeof port !== 'number' || !isValidPort(port)) continue;
    const key = `${svc.name}:${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      name: svc.name,
      port,
      url: `http://localhost:${port}/`,
      running: runningNames.has(svc.name),
    });
  }

  return out.sort((a, b) => Number(b.running) - Number(a.running) || a.port - b.port);
}

function readRecentMap(): Record<string, RecentBrowserUrl[]> {
  try {
    const raw = localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, RecentBrowserUrl[]>) : {};
  } catch {
    return {};
  }
}

function writeRecentMap(map: Record<string, RecentBrowserUrl[]>): void {
  try {
    localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Optional convenience storage.
  }
}

export function loadRecentBrowserUrls(workspaceId: string): RecentBrowserUrl[] {
  const list = readRecentMap()[workspaceId];
  if (!Array.isArray(list)) return [];
  return list.filter((entry): entry is RecentBrowserUrl => (
    Boolean(entry && typeof entry.url === 'string' && typeof entry.title === 'string' && typeof entry.visitedAt === 'string')
  ));
}

export function recordRecentBrowserUrl(
  workspaceId: string,
  entry: { url: string; title?: string },
): RecentBrowserUrl[] {
  const map = readRecentMap();
  const prev = Array.isArray(map[workspaceId]) ? map[workspaceId] : [];
  const next: RecentBrowserUrl[] = [
    {
      url: entry.url,
      title: entry.title?.trim() || entry.url,
      visitedAt: new Date().toISOString(),
    },
    ...prev.filter((item) => item && item.url !== entry.url),
  ].slice(0, MAX_RECENT_PER_WORKSPACE);
  map[workspaceId] = next;
  writeRecentMap(map);
  return next;
}

export function clearRecentBrowserUrls(workspaceId: string): void {
  const map = readRecentMap();
  delete map[workspaceId];
  writeRecentMap(map);
}
