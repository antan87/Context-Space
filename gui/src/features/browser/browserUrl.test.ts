import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearRecentBrowserUrls,
  extractServiceUrls,
  formatBrowserChatCitation,
  isSameOriginViewUrl,
  loadRecentBrowserUrls,
  normalizeAddressInput,
  recordRecentBrowserUrl,
} from './browserUrl.js';

describe('browserUrl helpers', () => {
  const ORIGIN = 'http://localhost:3100';
  const TOKEN = 'b'.repeat(43);

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('normalizes ports, localhost, /view/ paths, and bare domains', () => {
    expect(normalizeAddressInput('5173', ORIGIN)).toBe('http://localhost:5173/');
    expect(normalizeAddressInput(':4173/demo', ORIGIN)).toBe('http://localhost:4173/demo');
    expect(normalizeAddressInput('localhost:3000', ORIGIN)).toBe('http://localhost:3000/');
    expect(normalizeAddressInput(`/view/${TOKEN}/design/mock.html`, ORIGIN))
      .toBe(`${ORIGIN}/view/${TOKEN}/design/mock.html`);
    expect(normalizeAddressInput('example.com/docs', ORIGIN)).toBe('https://example.com/docs');
  });

  it('blocks dashboard routes on the app origin and dangerous schemes', () => {
    expect(normalizeAddressInput(`${ORIGIN}/api/config`, ORIGIN)).toBeNull();
    expect(normalizeAddressInput('http://127.0.0.1:3100/', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('http://[::1]:3100/api/config', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('javascript:alert(1)', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('file:///etc/passwd', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('data:text/html,hi', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('https://user:pw@example.com/', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('0', ORIGIN)).toBeNull();
    expect(normalizeAddressInput('not a url', ORIGIN)).toBeNull();
  });

  it('identifies same-origin /view/ URLs and formats citations', () => {
    expect(isSameOriginViewUrl(`${ORIGIN}/view/${TOKEN}/a.html`, ORIGIN)).toBe(true);
    expect(isSameOriginViewUrl('http://localhost:5173/view/' + TOKEN + '/a.html', ORIGIN)).toBe(false);
    expect(isSameOriginViewUrl(`${ORIGIN}/api/config`, ORIGIN)).toBe(false);
    expect(formatBrowserChatCitation('http://localhost:5173/', 'Vite dev'))
      .toBe('Regarding `http://localhost:5173/` (Vite dev): ');
    expect(formatBrowserChatCitation('http://localhost:5173/'))
      .toBe('Regarding `http://localhost:5173/`: ');
  });

  it('extracts deduplicated service URLs with running services first', () => {
    const services = [
      { name: 'docs', cwd: '/w', command: 'npm', args: ['run', 'docs'], port: 4173, source: 'package.json' as const },
      { name: 'api', cwd: '/w', command: 'node', args: ['server.js'], port: 3000, source: 'package.json' as const },
      { name: 'worker', cwd: '/w', command: 'node', args: ['worker.js'], source: 'package.json' as const },
    ];
    const running = [
      { name: 'api', pid: 123, config: services[1]!, startedAt: '2026-12-28T00:00:00.000Z' },
    ];
    expect(extractServiceUrls(services, running)).toEqual([
      { name: 'api', port: 3000, url: 'http://localhost:3000/', running: true },
      { name: 'docs', port: 4173, url: 'http://localhost:4173/', running: false },
    ]);
  });

  it('stores and clears recent URLs per workspace', () => {
    const bag = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => bag.get(k) ?? null,
      setItem: (k: string, v: string) => { bag.set(k, v); },
      removeItem: (k: string) => { bag.delete(k); },
    });
    recordRecentBrowserUrl('ws-1', { url: 'http://localhost:5173/', title: 'Vite' });
    recordRecentBrowserUrl('ws-1', { url: 'http://localhost:3000/', title: 'API' });
    recordRecentBrowserUrl('ws-1', { url: 'http://localhost:5173/', title: 'Vite updated' });
    expect(loadRecentBrowserUrls('ws-1').map((u) => [u.url, u.title])).toEqual([
      ['http://localhost:5173/', 'Vite updated'],
      ['http://localhost:3000/', 'API'],
    ]);
    clearRecentBrowserUrls('ws-1');
    expect(loadRecentBrowserUrls('ws-1')).toEqual([]);
  });
});
