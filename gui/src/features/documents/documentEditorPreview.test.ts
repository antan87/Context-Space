import { describe, expect, it } from 'vitest';
import { injectFitScript } from './DocumentEditor.js';
import { FIT_SCRIPT } from '../../lib/content/previewPolicy.js';

describe('injectFitScript', () => {
  it('injects FIT_SCRIPT immediately after <head>, <html>, <!doctype>, or at start', () => {
    const tag = `<script>${FIT_SCRIPT}</script>`;
    expect(injectFitScript('<!doctype html><html><head class="dark"><title>T</title></head><body>Hi</body></html>'))
      .toBe(`<!doctype html><html><head class="dark">${tag}<title>T</title></head><body>Hi</body></html>`);
    expect(injectFitScript('<html><body>No head</body></html>'))
      .toBe(`<html>${tag}<body>No head</body></html>`);
    expect(injectFitScript('<!doctype html><div>Fragment</div>'))
      .toBe(`<!doctype html>${tag}<div>Fragment</div>`);
    expect(injectFitScript('<div>Bare</div>'))
      .toBe(`${tag}<div>Bare</div>`);
  });
});
