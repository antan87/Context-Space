import { createElement, useContext } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { DocumentViewer } from './DocumentViewer.js';
import type { DocumentPreviewData } from './DocumentPreview.js';
import { DiagramFullScreenContext } from '../../components/diagramFixContext.js';

// DOMPurify needs a DOM, which these server renders do not have; the options it is given are pinned in previewPolicy.test.ts.
vi.mock('dompurify', () => ({ default: { sanitize: (html: string) => html } }));

describe('DocumentViewer', () => {
  const samplePreview: DocumentPreviewData = {
    name: 'test.md',
    kind: 'markdown',
    content: '# Hello world',
    size: 13,
    modifiedAt: '2026-10-18T12:00:00.000Z',
  };

  it('renders Watch button when onToggleWatch is provided (normal chrome)', () => {
    const onToggleWatch = vi.fn();
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
        watching: false,
        onToggleWatch,
        editable: true,
      }),
    );

    expect(html).toContain('Watch');
    expect(html).toContain('aria-label="Watch document for changes"');
    expect(html).toContain('aria-pressed="false"');
    // Not editing, so not disabled as an HTML attribute
    expect(html).not.toMatch(/<button\b[^>]*\sdisabled[=>][^>]*aria-label="Watch document for changes"/);
  });

  it('renders Watch button in active state when watching is true', () => {
    const onToggleWatch = vi.fn();
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
        watching: true,
        onToggleWatch,
        editable: true,
      }),
    );

    expect(html).toContain('Watching');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('text-emerald-500');
  });

  it('keeps Watch in the menu, not as a button, in fillChrome mode', () => {
    const onToggleWatch = vi.fn();
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
        fill: true,
        watching: false,
        onToggleWatch,
        editable: true,
      }),
    );

    // The watch toggle lives in the menu, so the title keeps its room.
    expect(html).toContain('aria-label="More document actions"');
    expect(html).not.toContain('aria-label="Watch document for changes"');
  });

  it('omits Watch button when onToggleWatch is not provided', () => {
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
      }),
    );

    expect(html).not.toContain('Watch document for changes');
  });

  it('disables Watch button during active editing in normal chrome', () => {
    const onToggleWatch = vi.fn();
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
        watching: false,
        onToggleWatch,
        editable: true,
        initialEditing: true,
      }),
    );

    expect(html).toContain('title="Cannot watch while editing"');
    expect(html).toMatch(/<button\b[^>]*\sdisabled[=>][^>]*aria-label="Watch document for changes"/);
    expect(html).toContain('aria-label="Save document"');
    expect(html).not.toContain('aria-label="Edit document"');
  });

  it('shows Save and hides Edit while editing in fillChrome mode', () => {
    const onToggleWatch = vi.fn();
    const html = renderToStaticMarkup(
      createElement(DocumentViewer, {
        title: 'test.md',
        preview: samplePreview,
        raw: false,
        fill: true,
        watching: true,
        onToggleWatch,
        editable: true,
        initialEditing: true,
      }),
    );

    expect(html).toContain('aria-label="More document actions"');
    expect(html).toContain('aria-label="Save document"');
    expect(html).not.toContain('aria-label="Edit document"');
  });

  it('shows a muted eye beside the title while watching, and none otherwise', () => {
    const render = (watching: boolean) => renderToStaticMarkup(createElement(DocumentViewer, { title: 'test.md', preview: samplePreview, raw: false, fill: true, watching, onToggleWatch: vi.fn() }));
    const on = render(true);
    expect(on).toContain('role="img"');
    expect(on).toContain('aria-label="Watching for changes"');
    expect(on).toContain('title="Watching for changes"');
    expect(render(false)).not.toContain('Watching for changes');
  });

  it('shows Download beside Edit when the document has no preview', () => {
    const docx: DocumentPreviewData = { name: 'brief.docx', kind: 'download', size: 10 };
    const html = renderToStaticMarkup(createElement(DocumentViewer, { title: 'brief.docx', preview: docx, raw: false, fill: true, downloadHref: '/dl/brief.docx' }));
    expect(html).toMatch(/<a [^>]*href="\/dl\/brief.docx"[^>]*>.*?Download/);
    const withPreview = renderToStaticMarkup(createElement(DocumentViewer, { title: 'test.md', preview: samplePreview, raw: false, fill: true, downloadHref: '/dl/test.md' }));
    expect(withPreview).not.toContain('Download');
  });

  describe('scripts of an HTML document', () => {
    const page: DocumentPreviewData = { name: 'page.html', kind: 'html', content: '<h1>A page</h1>', size: 16, modifiedAt: '2026-10-18T12:00:00.000Z' };

    it('run by default, in a frame that never shares the app\'s origin, with no switch and no warning', () => {
      for (const fill of [false, true]) {
        const html = renderToStaticMarkup(createElement(DocumentViewer, { title: 'page.html', preview: page, raw: false, fill }));
        expect(html).toContain('sandbox="allow-scripts"');
        expect(html).not.toContain('allow-same-origin');
        expect(html).not.toMatch(/Stop scripts|Run scripts|runs scripts/);
      }
    });

    it('call the source toggle "View source", never "Raw text"', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, { title: 'page.html', preview: page, raw: false, onToggleRaw: () => {} }));
      expect(html).toContain('View source');
      expect(html).not.toContain('Raw text');
    });

    it('show "View page" when the source is shown', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, { title: 'page.html', preview: page, raw: true, onToggleRaw: () => {} }));
      expect(html).toContain('View page');
    });

    it('with no chrome of its own in a reader that draws the header', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, { title: 'page.html', preview: page, raw: false, fill: true, chromeless: true }));
      expect(html).not.toContain('Copy path');
      expect(html).not.toContain('Expand document');
      expect(html).toContain('sandbox="allow-scripts"');
      expect(html).not.toContain('allow-same-origin');
    });
  });

  it('announces full-screen Expand capability to diagrams only when its own chrome is shown', () => {
    function Probe() {
      return createElement('span', { 'data-screen': useContext(DiagramFullScreenContext) });
    }
    const withDefaultChrome = renderToStaticMarkup(createElement(DocumentViewer, { title: 'doc.md', preview: null, raw: false, status: createElement(Probe) }));
    expect(withDefaultChrome).toContain('data-screen="available"');

    const withFillChrome = renderToStaticMarkup(createElement(DocumentViewer, { title: 'doc.md', preview: null, raw: false, fill: true, chromeless: false, status: createElement(Probe) }));
    expect(withFillChrome).toContain('data-screen="available"');

    const chromelessFill = renderToStaticMarkup(createElement(DocumentViewer, { title: 'doc.md', preview: null, raw: false, fill: true, chromeless: true, status: createElement(Probe) }));
    expect(chromelessFill).toContain('data-screen="none"');
  });

  it('shows a Copy picture button for non-chromeless image previews with a fileUrl', () => {
    const imagePreview: DocumentPreviewData = { name: 'assets/chart.png', kind: 'image', size: 120, modifiedAt: '2026-10-18T12:00:00.000Z' };
    const withChrome = renderToStaticMarkup(createElement(DocumentViewer, {
      title: 'assets/chart.png',
      preview: imagePreview,
      raw: false,
      fileUrl: '/api/workspace/demo/documents/file?name=assets%2Fchart.png',
    }));
    expect(withChrome).toContain('Copy picture');
    expect(withChrome).toContain('role="status"');

    const withFillChrome = renderToStaticMarkup(createElement(DocumentViewer, {
      title: 'assets/chart.png',
      preview: imagePreview,
      raw: false,
      fill: true,
      chromeless: false,
      fileUrl: '/api/workspace/demo/documents/file?name=assets%2Fchart.png',
    }));
    expect(withFillChrome).toContain('Copy picture');

    const chromelessImg = renderToStaticMarkup(createElement(DocumentViewer, {
      title: 'assets/chart.png',
      preview: imagePreview,
      raw: false,
      fill: true,
      chromeless: true,
      fileUrl: '/api/workspace/demo/documents/file?name=assets%2Fchart.png',
    }));
    expect(chromelessImg).not.toContain('Copy picture');
  });

  describe('in-place editing and read-only guidance (DC2)', () => {
    it('shows Write/Preview editor and Save/Cancel controls when initialEditing is true', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, {
        title: 'notes.md',
        preview: { ...samplePreview, name: 'notes.md', revision: 'rev-1', editable: true },
        raw: false,
        fill: true,
        editable: true,
        initialEditing: true,
        onSave: () => {},
      }));
      expect(html).toContain('aria-label="Save document"');
      expect(html).toContain('Cancel');
      expect(html).toContain('Write');
      expect(html).toContain('Preview');
      expect(html).toContain('<textarea');
      expect(html).toContain('# Hello world');
    });

    it('restores initialDraft text and displays Unsaved changes when dirty', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, {
        title: 'notes.md',
        preview: { ...samplePreview, name: 'notes.md', revision: 'rev-1', editable: true },
        raw: false,
        fill: true,
        editable: true,
        initialEditing: true,
        initialDraft: {
          draft: '# Unsaved draft content',
          baseContent: '# Hello world',
          baseRevision: 'rev-1',
        },
        onSave: () => {},
      }));
      expect(html).toContain('# Unsaved draft content');
      expect(html).toContain('Unsaved changes');
    });

    it('hides Edit button when editable is false and displays readOnly notice', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, {
        title: 'AGENTS.md',
        preview: { ...samplePreview, name: 'AGENTS.md', editable: false },
        raw: false,
        fill: true,
        editable: false,
        notice: createElement('p', { 'data-testid': 'reader-readonly-reason' }, 'Generated by ContextSpace — refreshed automatically.'),
      }));
      expect(html).not.toContain('aria-label="Edit document"');
      expect(html).toContain('Generated by ContextSpace — refreshed automatically.');
    });

    it('shows Move control in non-fill chrome when onMove is supplied', () => {
      const html = renderToStaticMarkup(createElement(DocumentViewer, {
        title: 'notes.md',
        preview: { ...samplePreview, name: 'notes.md', editable: true },
        raw: false,
        editable: true,
        onSave: () => {},
        onMove: async () => {},
      }));
      expect(html).toContain('aria-label="Move or rename document"');
    });
  });
});

it('opens an unsaved draft even without a preview and keeps the text visible during a storage failure', () => {
  const draft = '# Every character survives';
  const props = {
    title: 'moved.md',
    preview: null,
    raw: false,
    initialEditing: true,
    initialDraft: { draft, baseContent: '# Original', baseRevision: 'old-revision' },
    onSave: vi.fn(),
  };
  const failed = renderToStaticMarkup(createElement(DocumentViewer, { ...props, draftStorageError: 'storage' }));
  expect(failed).toContain('Unsaved changes');
  expect(failed).toContain('aria-label="Save document"');
  expect(failed).toContain(draft);
  expect(failed).toMatch(/role="alert"[^>]*>.*Your draft could not be saved locally/);
  expect(failed).toContain('Save the document or copy your text before leaving.');
  const recovered = renderToStaticMarkup(createElement(DocumentViewer, props));
  expect(recovered).toContain(draft);
  expect(recovered).not.toContain('could not be saved locally');
});
