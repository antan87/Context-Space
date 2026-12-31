import { expect, it } from 'vitest';

import type { DocumentCatalogKind } from '../../shared/documents.js';
import { partsOf, referencesOf } from './document-parts.js';

const kinds: Record<string, DocumentCatalogKind> = { md: 'markdown', html: 'html', png: 'image', svg: 'image', mp4: 'video', pdf: 'pdf', json: 'text', txt: 'text' };
const listed = (...files: string[]) => files.map((path) => ({ path, kind: kinds[path.split('.').at(-1)!]! }));
const parts = (files: string[], contents: Record<string, string> = {}) => Object.fromEntries(partsOf(listed(...files), new Map(Object.entries(contents))));

it('finds what a document shows, and nothing outside the workspace', () => {
  expect(referencesOf('notes/plan.md', 'markdown', '![a](pics/a%20b.png "t") [b](../c.png#x) <img src="d.png"> [e](https://x.org/e.png) ![f](../../f.png) ![g](data:image/png;base64,AA)'))
    .toEqual(['notes/pics/a b.png', 'c.png', 'notes/d.png']);
  expect(referencesOf('site/index.html', 'html', '<img src="/logo.png"><video poster=\'p.png\'></video><style>a{background:url("bg.svg?v=2")}</style><a href="//x.org/a.png">'))
    .toEqual(['logo.png', 'site/p.png', 'site/bg.svg']);
  expect(referencesOf('a.md', 'markdown', '![x](%E0%A4%A.png)')).toEqual([]);
});

it('puts a picture or video under the document that shows it, the nearest one first', () => {
  expect(parts(['README.md', 'design/page.html', 'design/look.png', 'demo.mp4', 'alone.png'], {
    'README.md': '![](design/look.png) [film](demo.mp4) [the page](design/page.html)', 'design/page.html': '<img src="look.png">',
  })).toEqual({ 'design/look.png': 'design/page.html', 'demo.mp4': 'README.md' });
});

it('puts the files of an app under its folder, but not what is read or opened by itself', () => {
  expect(parts(['app/package.json', 'app/README.md', 'app/index.html', 'app/src/logo.svg', 'app/web/package.json', 'app/web/tsconfig.json', 'spec.json', 'package.json']))
    .toEqual({ 'app/package.json': 'app', 'app/src/logo.svg': 'app', 'app/web/package.json': 'app/web', 'app/web/tsconfig.json': 'app/web' });
});

it('takes three or more pictures in a folder as a series, and leaves one or two and the ones at the top alone', () => {
  expect(parts(['shots/a.png', 'shots/b.png', 'shots/c.png', 'pair/a.png', 'pair/b.png', '1.png', '2.png', '3.png']))
    .toEqual({ 'shots/a.png': 'shots', 'shots/b.png': 'shots', 'shots/c.png': 'shots' });
});
