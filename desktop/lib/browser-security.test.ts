import { describe, expect, it } from 'vitest';
import {
  BROWSER_PARTITION,
  clampBoundsToWindow,
  computeViewportZoomFactor,
  isAllowedBrowserNavigation,
  normalizeBrowserUrl,
  sanitizeBrowserBounds,
  sanitizeViewportWidth,
} from './browser-security.js';

describe('desktop in-app browser security helpers', () => {
  const PORT = 43123;
  const TOKEN = 'a'.repeat(43);

  it('uses the dedicated persistent browser partition', () => {
    expect(BROWSER_PARTITION).toBe('persist:contextspace-browser');
  });

  it('normalizes ports, localhost shorthands, /view/ links, and bare domains', () => {
    expect(normalizeBrowserUrl('5173', PORT)).toBe('http://localhost:5173/');
    expect(normalizeBrowserUrl(':5173/checkout', PORT)).toBe('http://localhost:5173/checkout');
    expect(normalizeBrowserUrl('localhost:3000/app', PORT)).toBe('http://localhost:3000/app');
    expect(normalizeBrowserUrl('127.0.0.1:8080', PORT)).toBe('http://127.0.0.1:8080/');
    expect(normalizeBrowserUrl(`/view/${TOKEN}/design/mock.html`, PORT))
      .toBe(`http://localhost:${PORT}/view/${TOKEN}/design/mock.html`);
    expect(normalizeBrowserUrl('developer.mozilla.org/en-US/', PORT))
      .toBe('https://developer.mozilla.org/en-US/');
    expect(normalizeBrowserUrl('https://example.com/docs', PORT)).toBe('https://example.com/docs');
  });

  it('blocks dashboard routes on the assigned port across loopback spellings while allowing /view/', () => {
    const viewUrl = `http://localhost:${PORT}/view/${TOKEN}/design/page.html`;
    expect(isAllowedBrowserNavigation(viewUrl, PORT)).toBe(true);

    for (const blocked of [
      `http://localhost:${PORT}/`,
      `http://localhost:${PORT}/index.html`,
      `http://localhost:${PORT}/api/config`,
      `http://127.0.0.1:${PORT}/api/workspace/x/services`,
      `http://[::1]:${PORT}/api/config`,
      `http://localhost.:${PORT}/api/config`,
      `http://[::ffff:127.0.0.1]:${PORT}/api/config`,
      `http://0.0.0.0:${PORT}/`,
      `https://localhost:${PORT}/view/${TOKEN}/design/page.html`,
      `http://localhost:${PORT}/view/short/design/page.html`,
      `http://localhost:${PORT}/view/${TOKEN}/../secret.html`,
      `http://localhost:${PORT}/view/${TOKEN}/design%2fpage.html`,
      `http://localhost:${PORT}/view/${TOKEN}/design%5cpage.html`,
      `http://localhost:${PORT}/view/${TOKEN}/design/a%00.html`,
      `http://localhost:${PORT}/view/${TOKEN}/`,
    ]) {
      expect(isAllowedBrowserNavigation(blocked, PORT), blocked).toBe(false);
      expect(normalizeBrowserUrl(blocked, PORT), blocked).toBeNull();
    }
  });

  it('blocks dangerous schemes, credentials, and invalid ports', () => {
    for (const bad of [
      '',
      '   ',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,<h1>x</h1>',
      'chrome://settings',
      'devtools://devtools',
      'about:blank',
      'vscode://file/etc/passwd',
      'https://user:pass@example.com/',
      'http://user@localhost:5173/',
      '0',
      '99999',
      'not a url',
      'http://example.com/\nheader',
    ]) {
      expect(normalizeBrowserUrl(bad, PORT), bad).toBeNull();
    }
  });

  it('sanitizes and clamps native view bounds to finite integers', () => {
    expect(sanitizeBrowserBounds({ x: 10.7, y: -5, width: 640.2, height: 99999 })).toEqual({
      x: 11,
      y: 0,
      width: 640,
      height: 16384,
    });
    expect(sanitizeBrowserBounds({ x: Number.NaN, y: Infinity, width: -10, height: 'bad' })).toEqual({
      x: 0,
      y: 0,
      width: 0,
      height: 0,
    });
    expect(sanitizeBrowserBounds(null)).toEqual({ x: 0, y: 0, width: 0, height: 0 });
  });

  it('sanitizes viewport width, clamps bounds to window content size, and computes zoom factor', () => {
    expect(sanitizeViewportWidth(768)).toBe(768);
    expect(sanitizeViewportWidth(1280.4)).toBe(1280);
    expect(sanitizeViewportWidth(0)).toBeNull();
    expect(sanitizeViewportWidth(-390)).toBeNull();
    expect(sanitizeViewportWidth(null)).toBeNull();
    expect(sanitizeViewportWidth(Number.NaN)).toBeNull();
    expect(sanitizeViewportWidth(99999)).toBe(16384);

    expect(clampBoundsToWindow({ x: 596, y: 120, width: 768, height: 800 }, [1200, 800])).toEqual({
      x: 596,
      y: 120,
      width: 604,
      height: 680,
    });
    expect(clampBoundsToWindow({ x: 1300, y: 900, width: 400, height: 400 }, [1200, 800])).toEqual({
      x: 1200,
      y: 800,
      width: 0,
      height: 0,
    });
    expect(clampBoundsToWindow({ x: 100, y: 50, width: 400, height: 300 }, { width: 350, height: 250 })).toEqual({
      x: 100,
      y: 50,
      width: 250,
      height: 200,
    });
    expect(clampBoundsToWindow({ x: 10, y: 20, width: 300, height: 400 }, null)).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 400,
    });

    expect(computeViewportZoomFactor(600, null)).toBe(1);
    expect(computeViewportZoomFactor(600, 390)).toBe(1);
    expect(computeViewportZoomFactor(600, 768)).toBeCloseTo(600 / 768, 5);
    expect(computeViewportZoomFactor(600, 1280)).toBeCloseTo(600 / 1280, 5);
    expect(computeViewportZoomFactor(100, 1280)).toBe(0.25);
    expect(computeViewportZoomFactor(0, 1280)).toBe(1);
  });
});
