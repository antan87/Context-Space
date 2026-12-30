import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compare, findLoops, importsOf, inspect, partOf, readCoreOrder, readParts } from './check-boundaries.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const row = (name: string, where: string, mayUse: string) => `| ${name} | ${where} | What it does | ${mayUse} |`;
const page = (...rows: string[]) => ['| Part | Where | What it does | May use |', '|---|---|---|---|', ...rows].join('\n');
const PAGE = page(row('shared', '`src/types.ts` `src/chat/types.ts`', 'nothing'), row('tools', '`src/tools`', 'shared'), row('chat', '`src/chat`', 'shared tools'));
const parts = readParts(PAGE);
const look = (files: Record<string, string>) => inspect(new Map(Object.entries(files)), parts);

describe('the table of parts', () => {
  it('gives a file to the longest place that matches', () => {
    expect(partOf('src/chat/room.ts', parts)).toBe('chat');
    expect(partOf('src/chat/types.ts', parts)).toBe('shared');
    expect(partOf('src/chatter/room.ts', parts)).toBeNull();
  });

  it('refuses a table in which two parts could use each other, or that names an unknown part', () => {
    expect(() => readParts(page(row('a', '`a`', 'b'), row('b', '`b`', 'a')))).toThrow('must come before it');
    expect(() => readParts(page(row('a', '`a`', 'missing')))).toThrow('not a part');
    expect(() => readParts('no table')).toThrow('no table of parts');
  });

  it('is complete for the app: the real page can be read', () => {
    expect(readParts(readFileSync(path.join(ROOT, 'docs/parts.md'), 'utf8')).size).toBeGreaterThan(15);
  });
});

describe('the order inside the core', () => {
  const corePage = (places: string, ...folders: string[]) => [
    page(row('core', places, 'nothing')), '', '| Folder in `src/core` | What it holds |', '|---|---|',
    ...folders.map((folder) => `| ${folder} | Mentions \`src/core/other\` |`), '', 'Later text about `src/core/other`.',
  ].join('\n');
  const read = (markdown: string) => readCoreOrder(markdown, readParts(markdown));
  const PLACES = '`src/core/plan` `src/core/plan-old` `src/core/store` `src/core/switch.ts`';
  const good = corePage(PLACES, '`switch.ts`', '`store` `plan`', '`plan-old`');

  it('reads the folders from the first column, from top to bottom and left to right', () => {
    expect(read(good)).toEqual(['src/core/switch.ts', 'src/core/store', 'src/core/plan', 'src/core/plan-old']);
  });

  it('refuses a page where the two tables do not name the same folders, or one of them twice', () => {
    expect(() => read(corePage(PLACES, '`store`', '`plan`', '`plan-old`'))).toThrow('src/core/switch.ts has no place');
    expect(() => read(corePage('`src/core/plan`', '`plan`', '`gone`'))).toThrow('src/core/gone is in the order');
    expect(() => read(corePage('`src/core/plan`', '`plan`', '`plan`'))).toThrow('src/core/plan twice');
    expect(() => read(PAGE)).toThrow('no table of the folders');
  });

  it('reports an import of a later folder, also a type or an import inside a function, and nothing else', () => {
    const files = new Map(Object.entries({
      'src/core/switch.ts': '',
      'src/core/store/write.ts': `import '../switch.js'; import './read.js'; import type { Plan } from '../plan/plan.js';`,
      'src/core/store/read.ts': `const later = () => import('../plan-old/move.js');`,
      'src/core/plan/plan.ts': `import '../store/read.js';`,
      'src/core/plan-old/move.ts': `import '../plan/plan.js'; import '../store/write.js';`,
    }));
    expect(inspect(files, readParts(good), read(good)).uses).toEqual([
      'src/core/store/read.ts -> src/core/plan-old/move.ts',
      'src/core/store/write.ts -> src/core/plan/plan.ts',
    ]);
  });

  it('is complete for the app: the real page can be read', () => {
    expect(read(readFileSync(path.join(ROOT, 'docs/parts.md'), 'utf8')).length).toBeGreaterThan(15);
  });
});

describe('imports', () => {
  it('finds every kind, and knows which ones run when a file starts', () => {
    const found = importsOf('a.ts', `
      import one from './one.js';
      import type { Two } from './two.js';
      import { type Three } from './three.js';
      import { type Four, five } from './four.js';
      import './six.js';
      export { seven } from './seven.js';
      export type { Eight } from './eight.js';
      export * from './nine.js';
      import path from 'node:path';
      const later = async () => import('./ten.js');
      type Eleven = import('./eleven.js').Eleven;
      // import './comment.js';
      const text = "import './text.js'";
    `);
    expect(found.filter((item) => item.runs).map((item) => item.name)).toEqual(['./one.js', './four.js', './six.js', './seven.js', './nine.js']);
    expect(found.filter((item) => !item.runs).map((item) => item.name)).toEqual(['./two.js', './three.js', './eight.js', './ten.js', './eleven.js']);
  });

  it('reports a use the table does not list, also when it is only a type', () => {
    const { uses, homeless } = look({
      'src/types.ts': '',
      'src/chat/room.ts': `import { run } from '../tools/run.js'; import type { A } from '../types.js';`,
      'src/tools/run.ts': `import type { Room } from '../chat/room.js';`,
      'src/tools/index.ts': '',
      'src/chat/view.tsx': `import '../tools/index.js';`,
      'src/new/thing.ts': '',
    });
    expect(uses).toEqual(['src/tools/run.ts -> src/chat/room.ts']);
    expect(homeless).toEqual(['src/new/thing.ts']);
  });
});

describe('loops', () => {
  it('finds files that import each other, and leaves out those that only lead to them', () => {
    const graph = new Map([['a', ['b']], ['b', ['c']], ['c', ['b', 'd']], ['d', []], ['e', ['f']], ['f', ['g']], ['g', ['e']]]);
    expect(findLoops(graph)).toEqual([['e', 'f', 'g'], ['b', 'c']]);
  });

  it('does not count a type or an import inside a function', () => {
    expect(look({ 'src/tools/a.ts': `import './b.js';`, 'src/tools/b.ts': `import type { A } from './a.js'; const later = () => import('./a.js');` }).loops).toEqual([]);
  });
});

describe('the known list', () => {
  const known = { uses: ['a -> b', 'c -> d'], loops: [['a', 'b', 'c'], ['x', 'y']] };

  it('accepts what it lists, and a loop that lost a file', () => {
    expect(compare({ uses: ['a -> b', 'c -> d'], loops: [['a', 'b'], ['x', 'y']] }, known))
      .toEqual({ newUses: [], goneUses: [], newLoops: [], goneFromLoops: ['c'] });
  });

  it('reports a new use, a new file in a loop, a new loop, and two loops that became one', () => {
    expect(compare({ uses: ['a -> b', 'a -> d'], loops: [] }, known)).toMatchObject({ newUses: ['a -> d'], goneUses: ['c -> d'] });
    for (const loop of [['a', 'b', 'n'], ['n', 'o'], ['a', 'b', 'c', 'x', 'y']]) {
      expect(compare({ uses: [], loops: [loop] }, known).newLoops).toEqual([loop]);
    }
  });
});
