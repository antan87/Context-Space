import { describe, expect, it } from 'vitest';
import { exactLocalOrigin, externalLinkTarget, isAppShellNavigation, isDocumentBrowserOpenUrl, isExactLocalOrigin, isTrustedIpcEvent } from './security.js';

describe('desktop renderer security helpers', () => {
  it('accepts only the exact localhost origin and assigned port', () => {
    expect(exactLocalOrigin(43123)).toBe('http://localhost:43123');
    expect(isExactLocalOrigin('http://localhost:43123/', 43123)).toBe(true);
    expect(isExactLocalOrigin('http://localhost:431230/', 43123)).toBe(false);
    expect(isExactLocalOrigin('http://localhost:43123.evil.example/', 43123)).toBe(false);
    expect(isExactLocalOrigin('http://localhost:43124/', 43123)).toBe(false);
  });

  it('rejects userinfo, data URLs, non-http schemes, and invalid ports', () => {
    expect(isExactLocalOrigin('http://user@localhost:43123/', 43123)).toBe(false);
    expect(isExactLocalOrigin('http://localhost:43123@evil.example/', 43123)).toBe(false);
    expect(isExactLocalOrigin('data:text/html,<h1>no</h1>', 43123)).toBe(false);
    expect(isExactLocalOrigin('https://localhost:43123/', 43123)).toBe(false);
    expect(isExactLocalOrigin('http://localhost:0/', 0)).toBe(false);
  });

  it('requires exact webContents, main frame, and main-frame origin for IPC', () => {
    const mainFrame = { url: 'http://localhost:43123/dashboard' };
    const webContents = { mainFrame };
    const window = { webContents };
    expect(isTrustedIpcEvent({ sender: webContents, senderFrame: mainFrame }, window, 43123)).toBe(true);
    expect(isTrustedIpcEvent({ sender: {}, senderFrame: mainFrame }, window, 43123)).toBe(false);
    expect(isTrustedIpcEvent({ sender: webContents, senderFrame: { url: mainFrame.url } }, window, 43123)).toBe(false);
    expect(isTrustedIpcEvent({ sender: webContents, senderFrame: { url: 'data:text/html,evil' } }, window, 43123)).toBe(false);
    expect(isTrustedIpcEvent({ sender: webContents, senderFrame: { url: 'http://localhost:431230/' } }, window, 43123)).toBe(false);
  });
});

describe('desktop navigation guard', () => {
  it('keeps the window on the app shell only', () => {
    expect(isAppShellNavigation('http://localhost:43123/', 43123)).toBe(true);
    expect(isAppShellNavigation('http://localhost:43123/#/workspaces/demo/documents', 43123)).toBe(true);
    expect(isAppShellNavigation('http://localhost:43123/index.html', 43123)).toBe(true);
    // A local file path clicked in a document resolves to another path on the
    // dashboard origin; loading it replaced the app with a bare 404.
    expect(isAppShellNavigation('http://localhost:43123/home/me/workspace/assessment/01.jpeg', 43123)).toBe(false);
    expect(isAppShellNavigation('http://localhost:43123/api/config', 43123)).toBe(false);
    expect(isAppShellNavigation('http://localhost:43124/', 43123)).toBe(false);
    expect(isAppShellNavigation('https://example.com/', 43123)).toBe(false);
  });

  it('hands only public web and mail links to the system handler', () => {
    expect(externalLinkTarget('https://github.com/antan87/Context-Space/releases/latest')).toBe('https://github.com/antan87/Context-Space/releases/latest');
    expect(externalLinkTarget('https://github.com/antan87/NexusFlow/releases/latest')).toBe('https://github.com/antan87/NexusFlow/releases/latest');
    expect(externalLinkTarget('https://www.w3.org/WAI/WCAG22/Understanding/labels-or-instructions.html')).toContain('w3.org');
    expect(externalLinkTarget('mailto:team@example.com')).toBe('mailto:team@example.com');
    for (const url of [
      'http://localhost:43123/api/config', 'http://127.0.0.1:43123/', 'http://[::1]:3000/', 'http://app.localhost/',
      'http://0.0.0.0:8080/', 'https://user:secret@example.com/', 'file:///etc/passwd', 'javascript:alert(1)',
      'data:text/html,<h1>x</h1>', 'vscode://file/etc/passwd', 'not a url',
      // Other spellings of this computer: a trailing dot, the unspecified address, IPv4 inside IPv6.
      'http://localhost.:3100/', 'http://127.0.0.1.:3100/', 'http://[::]:3100/', 'http://[::ffff:127.0.0.1]:3100/',
      'http://[::ffff:0.0.0.0]/', 'http://2130706433/',
    ]) {
      expect(externalLinkTarget(url)).toBeNull();
    }
  });

  it('opens web names that only start like this computer, the same as the chat\'s sign-in card', () => {
    for (const url of ['https://127.example.com/', 'https://127.0.0.1.example.com/', 'https://localhost.example.com/', 'https://[::ffff:808:808]/']) {
      expect(externalLinkTarget(url)).toBe(url);
    }
  });

  it('allows local document preview URLs with open=1 when assignedPort matches', () => {
    const validUrl = 'http://localhost:43123/api/workspace/demo-ws/documents/file?name=report.html&open=1';
    expect(isDocumentBrowserOpenUrl(validUrl, 43123)).toBe(true);
    expect(externalLinkTarget(validUrl, 43123)).toBe(validUrl);

    // Rejects if port does not match
    expect(isDocumentBrowserOpenUrl(validUrl, 43124)).toBe(false);
    expect(externalLinkTarget(validUrl, 43124)).toBeNull();

    // Rejects if open=1 query parameter is missing
    const withoutOpen = 'http://localhost:43123/api/workspace/demo-ws/documents/file?name=report.html';
    expect(isDocumentBrowserOpenUrl(withoutOpen, 43123)).toBe(false);
    expect(externalLinkTarget(withoutOpen, 43123)).toBeNull();

    // Rejects if route is not documents/file
    const configUrl = 'http://localhost:43123/api/workspace/demo-ws/config?open=1';
    expect(isDocumentBrowserOpenUrl(configUrl, 43123)).toBe(false);
    expect(externalLinkTarget(configUrl, 43123)).toBeNull();

    // Rejects other localhost paths even if open=1
    expect(externalLinkTarget('http://localhost:43123/api/config?open=1', 43123)).toBeNull();
  });

  it('allows scoped read-only /view/<token>/<path> URLs when assignedPort matches', () => {
    const token = 'a'.repeat(43);
    const validNested = `http://localhost:43123/view/${token}/design/wireframe.html`;
    const validEncoded = `http://localhost:43123/view/${token}/design/my%20wireframe.html?frame=1`;
    expect(isDocumentBrowserOpenUrl(validNested, 43123)).toBe(true);
    expect(externalLinkTarget(validNested, 43123)).toBe(validNested);
    expect(isDocumentBrowserOpenUrl(validEncoded, 43123)).toBe(true);
    expect(externalLinkTarget(validEncoded, 43123)).toBe(validEncoded);

    // Rejects wrong port, non-localhost, credentials
    expect(isDocumentBrowserOpenUrl(validNested, 43124)).toBe(false);
    expect(externalLinkTarget(validNested, 43124)).toBeNull();
    expect(isDocumentBrowserOpenUrl(`http://127.0.0.1:43123/view/${token}/design/wireframe.html`, 43123)).toBe(false);
    expect(isDocumentBrowserOpenUrl(`http://user@localhost:43123/view/${token}/design/wireframe.html`, 43123)).toBe(false);

    // Rejects short/invalid tokens, missing path segment, traversal, encoded separators, and download=1
    for (const bad of [
      `http://localhost:43123/view/short/design/wireframe.html`,
      `http://localhost:43123/view/${'a'.repeat(31)}/a.html`,
      `http://localhost:43123/view/${'a'.repeat(129)}/a.html`,
      `http://localhost:43123/view/${token}`,
      `http://localhost:43123/view/${token}/`,
      `http://localhost:43123/view/${token}/../secret.html`,
      `http://localhost:43123/view/${token}/%2e%2e/secret.html`,
      `http://localhost:43123/view/${token}/design%2fwireframe.html`,
      `http://localhost:43123/view/${token}/design%5cwireframe.html`,
      `http://localhost:43123/view/${token}/design/a%00.html`,
      `http://localhost:43123/view/${token}/design/wireframe.html?download=1`,
      `http://localhost:43123/view/${token}/design//wireframe.html`,
    ]) {
      expect(isDocumentBrowserOpenUrl(bad, 43123), bad).toBe(false);
      expect(externalLinkTarget(bad, 43123), bad).toBeNull();
    }
  });
});
