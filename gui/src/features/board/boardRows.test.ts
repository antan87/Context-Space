import { describe, expect, it } from 'vitest';
import type { WorkDocument } from '../../types.js';
import type { PlanFileView } from '../plan/planFile.js';
import type { WhatsNewView } from '../plan/whatsNew.js';
import { buildBoardAreas } from './areas/build.js';
import type { BoardArea } from './areas/types.js';
import type { BoardCard, BoardView } from './boardData.js';
import { boardEdges, nodeRects, type BoardNode, type Rect } from './boardLayout.js';
import { ITEM_HEIGHT, READABLE_ZOOM, ROW_SIZE, answersThatFit, areaBoardLayout, areaLayout, areaPlace, areaRowIds, areaRowOf, areaRows, areaStage, areaView, waitingHeight } from './boardRows.js';

const at = (n: number) => `2026-10-${String(n).padStart(2, '0')}T00:00:00Z`;
const card = (id: string, title: string, extra: Partial<BoardCard> = {}): BoardCard => ({
  id, kind: 'note', title, body: `Body for ${title}`, pinned: false, archived: false, by: 'user', at: at(1), updatedBy: 'user', updatedAt: at(1), area: 'checkpoint:cp', ...extra,
} as BoardCard);
const file = (id: string, title: string, extra: Partial<BoardCard> = {}): BoardCard => card(id, title, { kind: 'file', path: `${id}.png`, description: 'd', ...extra } as Partial<BoardCard>);
const doc = (id: string, title: string): WorkDocument => ({
  id, title, role: 'design', status: 'approved', scope: { milestoneId: 'cp' }, summary: `About ${title}`, createdAt: at(1), updatedAt: at(1),
});
const newsOf = (repos = 1, commits = 3): WhatsNewView => ({
  basis: 'stream', at: '2026-10-24T12:00:00Z', from: '2026-10-24T11:00:00Z',
  commits: Array.from({ length: repos }, (_, r) => ({
    repo: r === 0 ? 'api' : `repo${r}`, more: 0,
    commits: Array.from({ length: commits }, (_, c) => ({ sha: `${r}${c}abcdef0`, subject: `Commit ${r}.${c}`, author: 'A', at: `2026-10-24T11:${String(10 + c).padStart(2, '0')}:00Z` })),
  })),
});
const planOf = (open: number, done: number, decisions = 0): PlanFileView => {
  const steps = [
    ...Array.from({ length: done }, (_, i) => ({ key: `d${i}`, text: `Done step ${i}`, done: true })),
    ...Array.from({ length: open }, (_, i) => ({ key: `s${i}`, text: `Open step ${i} with some words`, done: false })),
  ];
  const list = Array.from({ length: decisions }, (_, i) => ({ key: `q${i}`, question: `Question ${i} for you?` }));
  return {
    title: 'P', checkpoints: [
      { key: 'earlier', title: 'Earlier', done: true, steps: [{ key: 'e1', text: 'Earlier step', done: true }], decisions: [] },
      { key: 'cp', title: 'The checkpoint', done: false, steps, decisions: list },
    ], steps: [], decisions: [], waiting: list.map((d) => d.key),
  };
};
const areaOf = (plan: PlanFileView, cards: BoardCard[], opts: { docs?: WorkDocument[]; news?: WhatsNewView; id?: string } = {}) =>
  buildBoardAreas({ plan, documents: opts.docs, news: opts.news, board: { cards, positions: {}, links: [] } as BoardView }).find((a) => a.id === (opts.id ?? 'checkpoint:cp'))!;

const overlap = (a: Rect, b: Rect) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
const byId = (nodes: BoardNode[], id: string) => nodes.find((n) => n.id === id)!;
const big = { width: 1600, height: 1200 };

describe('areaBoardLayout v2: which row is which', () => {

  it('shows pinned cards first, then the newest, and puts the cards of other or missing steps under "Not tied to a step"', () => {
    const area = areaOf(planOf(2, 0), [
      card('old-pinned', 'Old pinned', { at: at(1), pinned: true }), card('new', 'New', { at: at(8) }), card('mid', 'Mid', { at: at(4) }),
      card('d', 'Dangling', { step: 'nope', at: at(2) }), card('l', 'Loose'),
    ]);
    const rows = areaRows(area, { size: big });
    expect(rows[0]!.id).toBe('lane:board');
    expect(rows[0]!.items.map((i) => i.id)).toEqual(['old-pinned', 'new', 'mid', 'd', 'l']);
    const nodes = areaBoardLayout(area, { size: big });
    expect(byId(nodes, 'old-pinned').position.x).toBeLessThan(byId(nodes, 'new').position.x);
  });

  it('has only documents, commits and loose cards in an Area with no plan steps, and no waiting frame', () => {
    const area = buildBoardAreas({ board: { cards: [card('w', 'W', { area: undefined })], positions: {}, links: [] } as BoardView, documents: [doc('wd', 'Work doc')] })[0]!;
    expect(area.id).toBe('area:work');
    expect(areaRows(area, { size: big }).map((r) => r.id)).toEqual(['lane:board', 'lane:documents']);
    expect(areaBoardLayout(area, { size: big }).some((n) => n.type === 'checkpoint')).toBe(false);
  });
});

describe('areaBoardLayout v2: width', () => {
  // The rows hold what is tied to no step (an Area of the plan is a story; its steps are not rows any more)
  const many = Array.from({ length: 9 }, (_, i) => card(`m${i}`, `Many ${i}`, { at: at(1 + i) }));
  const area = () => areaOf(planOf(2, 0), many);

  it('ends a row that has more than fits with a "+N more" button, and opening the row shows them all', () => {
    const size = { width: 1100, height: 300 };
    const closed = areaBoardLayout(area(), { size });
    const shown = closed.filter((n) => n.id.startsWith('m')).length;
    const more = byId(closed, 'lane:board:more') as BoardNode & { data: { count: number; holds: string[] } };
    expect(more.type).toBe('more');
    expect(shown).toBeGreaterThan(0);
    expect(shown + more.data.count).toBe(9);
    expect(more.data.holds).toHaveLength(more.data.count);
    const open = areaLayout(area(), { size: { width: 1100, height: 1400 }, openRow: 'lane:board' });
    expect(open.nodes.filter((n) => n.id.startsWith('m'))).toHaveLength(9);
    expect(open.nodes.some((n) => n.id.endsWith(':more'))).toBe(false);
  });

  it('puts every row\'s things under its header, in lines across the whole width, one to a line on a narrow canvas', () => {
    expect(areaStage({ width: 1100, height: 800 }).columns).toBe(3);
    const narrow = areaStage({ width: 420, height: 800 });
    expect(narrow.columns).toBe(1);
    const nodes = areaBoardLayout(area(), { size: { width: 420, height: 800 } });
    const head = byId(nodes, 'lane:board');
    expect(head.width).toBeGreaterThanOrEqual(narrow.width - ROW_SIZE.more - ROW_SIZE.gap);
    const first = byId(nodes, 'm8');
    expect(first.position.y).toBeGreaterThan(head.position.y);
    expect(first.position.x).toBe(0);
    for (const rect of nodeRects(nodes).values()) expect(rect.x + rect.width).toBeLessThanOrEqual(narrow.width);
  });
});

describe('areaBoardLayout v2: height', () => {
  const plan = planOf(4, 3, 2);
  const cards = [
    ...Array.from({ length: 3 }, (_, i) => file(`f${i}`, `File ${i}`, { step: 's0', at: at(10 + i) })),
    file('t1', 'Tied one', { step: 's1', at: at(4) }),
    file('l1', 'Loose one'), file('l2', 'Loose two'),
  ];
  const area = () => areaOf(plan, cards, { docs: [doc('d1', 'Doc'), doc('d2', 'Doc two')], news: newsOf(2) });

  it('pages an opened row that does not fit, with the newest first and a page nobody has to scroll to, and every card is on some page', () => {
    const lots = Array.from({ length: 30 }, (_, i) => file(`p${i}`, `Page card ${i}`, { at: at(1 + i) }));
    const a = areaOf(planOf(2, 0), lots, { docs: [doc('d1', 'Doc')] });
    const size = { width: 1100, height: 700 };
    const first = areaLayout(a, { size, openRow: 'lane:board', page: 0 });
    expect(first.open!.pages).toBeGreaterThan(1);
    const pager = byId(first.nodes, 'lane:board:pager') as BoardNode & { data: { from: number; to: number; total: number; page: number } };
    expect(pager.type).toBe('pager');
    expect(pager.data).toMatchObject({ from: 1, total: 30, page: 0 });
    const seen = new Set<string>();
    let expectedFrom = 1;
    for (let page = 0; page < first.open!.pages; page += 1) {
      const result = areaLayout(a, { size, openRow: 'lane:board', page });
      const p = byId(result.nodes, 'lane:board:pager') as typeof pager;
      expect(p.data.from).toBe(expectedFrom);
      expectedFrom = p.data.to + 1;
      for (const n of result.nodes) if (n.id.startsWith('p')) seen.add(n.id);
      for (const [, rect] of nodeRects(result.nodes)) expect(rect.y + rect.height).toBeLessThanOrEqual(areaStage(size).height);
    }
    expect(seen.size).toBe(30);
    // the oldest is on the last page, and a jump to it says which
    expect(areaPlace(a, { size }, 'p0')).toEqual({ row: 'lane:board', page: first.open!.pages - 1 });
    expect(areaPlace(a, { size }, 'p29')!.page).toBe(0);
    // a page past the end is the last page
    expect(areaLayout(a, { size, openRow: 'lane:board', page: 99 }).open!.page).toBe(first.open!.pages - 1);
  });

  it('draws no static "not shown" tile: every thing of an open row is on a page', () => {
    const lots = Array.from({ length: 30 }, (_, i) => file(`q${i}`, `Q ${i}`, { at: at(1 + (i % 28)) }));
    const a = areaOf(planOf(2, 0), lots);
    for (const size of [{ width: 400, height: 560 }, { width: 886, height: 606 }, { width: 1280, height: 800 }]) {
      const ids0 = areaLayout(a, { size, openRow: 'lane:board' });
      const seen = new Set<string>();
      for (let page = 0; page < ids0.open!.pages; page += 1) areaLayout(a, { size, openRow: 'lane:board', page }).nodes.forEach((n) => seen.add(n.id));
      expect([...seen].filter((id) => id.startsWith('q'))).toHaveLength(30);
      expect([...seen].some((id) => id.includes('not shown'))).toBe(false);
    }
  });

  it('lets go of a row that is not there', () => {
    expect(areaBoardLayout(area(), { news: newsOf(2), size: big, openRow: 'row:nope' })).toEqual(areaBoardLayout(area(), { news: newsOf(2), size: big }));
    expect(areaRowIds(area(), { news: newsOf(2), size: big })).toContain('lane:board');
    expect(areaRowIds(area(), { news: newsOf(2), size: big })).not.toContain('row:nope');
  });

  it('marks document cards fresh when document is in news', () => {
    const freshNews: WhatsNewView = {
      reader: 'user',
      at: '2026-10-24T12:00:00Z',
      from: '2026-10-24T10:00:00Z',
      basis: 'last-look',
      empty: false,
      plan: { items: [], more: 0 },
      documents: { items: [{ name: 'Doc', kind: 'markdown', change: 'changed', at: '2026-10-24T11:45:00Z' }], more: 0 },
      knowledge: { items: [], more: 0 },
      problems: [],
      commits: [],
    };
    const area = areaOf(planOf(4, 2, 2), [], { docs: [doc('d1', 'Doc')], news: freshNews });
    const nodes = areaBoardLayout(area, { news: freshNews, size: big, openRow: 'lane:documents' });
    const docNode = nodes.find((n) => n.type === 'document');
    expect(docNode).toBeDefined();
    expect((docNode!.data as any).fresh).toBe(true);
  });

  it('keeps the view fixed at the readable zoom, with the rows starting at the top left', () => {
    expect(areaView()).toEqual({ x: ROW_SIZE.padX, y: ROW_SIZE.top, zoom: READABLE_ZOOM });
    expect(READABLE_ZOOM).toBeGreaterThanOrEqual(0.9);
    // that every text drawn at that zoom is at least 11 px is checked in the browser (e2e/board.spec.ts)
    // and every canvas of at least 400 px holds a card across
    expect(areaStage({ width: 400, height: 560 }).width).toBeGreaterThanOrEqual(ROW_SIZE.card);
  });
});


describe('areaBoardLayout v2: the space is filled', () => {
  // The real board: 13 open steps, 12 done, 10 cards tied to no step, a repository with commits, two decisions that wait
  const plan = planOf(13, 12, 2);
  const cards = [file('p1', 'Picture 1'), ...Array.from({ length: 9 }, (_, i) => file(`p${i + 2}`, `Picture ${i + 2}`, { at: at(2 + i) }))];
  const area = () => areaOf(plan, cards, { news: newsOf(1, 5) });
  const drawn = (size: { width: number; height: number }) => areaBoardLayout(area(), { news: newsOf(1, 5), size }).filter((n) => n.type === 'file').length;

  it('shows at least 2 pictures on the canvas the Board gets at 1280x800 with the index open (678x574; 4 at 678x606), 2 in the narrow pane, and most of them on a big screen', () => {
    expect(drawn({ width: 678, height: 574 })).toBeGreaterThanOrEqual(2);
    expect(drawn({ width: 678, height: 606 })).toBeGreaterThanOrEqual(4);
    expect(drawn({ width: 414, height: 640 })).toBeGreaterThanOrEqual(2);
    expect(drawn({ width: 1480, height: 880 })).toBeGreaterThanOrEqual(7);
  });

});

describe('areaBoardLayout v2: an opened row is never poorer than the closed one', () => {
  const plan = planOf(6, 2, 3);
  const cards = [
    ...Array.from({ length: 8 }, (_, i) => file(`a${i}`, `Picture ${i}`, { step: 's0', at: at(2 + i) })),
    ...Array.from({ length: 8 }, (_, i) => card(`n${i}`, `Note ${i}`, { at: at(2 + i) })),
  ];
  const area = () => areaOf(plan, cards, { docs: [doc('d1', 'Doc 1'), doc('d2', 'Doc 2')], news: newsOf(1, 5) });
  const shownOf = (nodes: BoardNode[], itemIds: Set<string>) => nodes.filter((n) => itemIds.has(n.id)).length;

  it('shows at least as many things of the row on its page as the closed view shows of it', () => {
    for (const size of [{ width: 1100, height: 700 }, { width: 480, height: 800 }, { width: 678, height: 574 }]) {
      const rows = areaRows(area(), { news: newsOf(1, 5), size });
      const closed = areaBoardLayout(area(), { news: newsOf(1, 5), size });
      for (const row of rows) {
        const itemIds = new Set(row.items.map((item) => item.id));
        if (itemIds.size === 0) continue;
        const opened = areaBoardLayout(area(), { news: newsOf(1, 5), size, openRow: row.id });
        expect(shownOf(opened, itemIds), `${size.width}x${size.height} ${row.id}`).toBeGreaterThanOrEqual(shownOf(closed, itemIds));
      }
    }
  });
});

describe('areaBoardLayout v2: nothing overlaps, everything fits and everything can be reached', () => {
  const random = (seed: number) => () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const sizes = [
    { width: 400, height: 560 }, { width: 460, height: 700 }, { width: 520, height: 600 }, { width: 700, height: 640 }, { width: 886, height: 606 },
    { width: 1100, height: 700 }, { width: 1280, height: 800 }, { width: 1600, height: 1000 },
  ];

  it('holds for generated Areas from 400x560 up to 1600x1000, in the default layout, with each row open and on each of its pages', () => {
    for (let seed = 1; seed <= 40; seed += 1) {
      const rand = random(seed);
      const pick = (max: number) => Math.floor(rand() * (max + 1));
      const open = pick(15);
      const done = pick(15);
      const plan = planOf(open, done, pick(3));
      const cards: BoardCard[] = Array.from({ length: pick(20) }, (_, i) => {
        const where = rand();
        const key = where < 0.25 ? undefined : where < 0.35 ? 'dangling' : rand() < 0.4 && done > 0 ? `d${pick(done - 1)}` : open > 0 ? `s${pick(open - 1)}` : undefined;
        const extra = { title: `Card ${i} ${'a long title '.repeat(pick(8))}`, ...(key ? { step: key } : {}), pinned: rand() < 0.15, at: `2026-10-${String(1 + (i % 28)).padStart(2, '0')}T00:00:00Z` };
        return rand() < 0.5 ? card(`c${i}`, 'x', extra) : file(`c${i}`, 'x', extra);
      });
      const news = newsOf(pick(2), 1 + pick(11));
      const docs = Array.from({ length: pick(3) }, (_, i) => doc(`doc${i}`, `Document ${i}`));
      const area = areaOf(plan, cards, { docs, news });
      const everything = [...area.cards.map((c) => c.id), ...area.documents.map((d) => `document:${d.id}`), ...area.repos.flatMap((r) => r.cards.map((c) => c.id))];
      for (const size of sizes) {
        const stage = areaStage(size);
        const where = `seed ${seed} ${size.width}x${size.height}`;
        // The row that is not tied to a step may have two tabs: each is a state of its own
        const tabsOf: Array<'media' | 'notes' | undefined> = areaRows(area, { news, size }).some((row) => row.tabs) ? ['media', 'notes'] : [undefined];
        const states: Array<{ row: string | null; page: number; tab?: 'media' | 'notes' }> = tabsOf.map((tab) => ({ row: null, page: 0, ...(tab ? { tab } : {}) }));
        for (const row of areaRowIds(area, { news, size })) {
          for (const tab of tabsOf) {
            const first = areaLayout(area, { news, size, openRow: row, page: 0, ...(tab ? { tab } : {}) });
            for (let page = 0; page < (first.open?.pages ?? 1); page += 1) states.push({ row, page, ...(tab ? { tab } : {}) });
          }
        }
        const reached = new Set<string>();
        for (const state of states) {
          const { nodes } = areaLayout(area, { news, size, openRow: state.row, page: state.page, ...(state.tab ? { tab: state.tab } : {}) });
          const rects = [...nodeRects(nodes).entries()];
          for (const [id, rect] of rects) {
            expect(rect.x, `${where} ${state.row}/${state.page} ${id} left`).toBeGreaterThanOrEqual(0);
            expect(rect.x + rect.width, `${where} ${state.row}/${state.page} ${id} right`).toBeLessThanOrEqual(Math.max(stage.width, 272));
            expect((rect.y + rect.height) * READABLE_ZOOM, `${where} ${state.row}/${state.page} ${id} bottom`).toBeLessThanOrEqual(size.height - ROW_SIZE.top - ROW_SIZE.bottom + 0.5);
          }
          for (let i = 0; i < rects.length; i += 1) for (let j = i + 1; j < rects.length; j += 1) {
            expect(overlap(rects[i]![1], rects[j]![1]), `${where} ${state.row}/${state.page}: ${rects[i]![0]} vs ${rects[j]![0]}`).toBe(false);
          }
          for (const n of nodes) {
            reached.add(n.id);
            // A thing is never drawn smaller, or taller, than its compact variant is
            if (n.type === 'note' || n.type === 'file' || n.type === 'document' || n.type === 'commit' || n.type === 'placeholder') {
              expect(n.height, `${where} ${state.row}/${state.page}: ${n.id} is ${n.type}`).toBe(ITEM_HEIGHT[n.type]);
              expect(n.width, `${where}: ${n.id} fills its column`).toBe(areaStage(size).cardWidth);
              expect(n.width).toBeGreaterThanOrEqual(ROW_SIZE.card);
              expect(n.width).toBeLessThanOrEqual(ROW_SIZE.maxCard);
            }
          }
        }
        for (const id of everything) {
          expect(reached.has(id), `${where}: ${id} is drawn in no state`).toBe(true);
          expect(areaPlace(area, { news, size }, id), `${where}: ${id} has no place`).not.toBeNull();
        }
      }
    }
  }, 60_000);
});

describe('lines to things that are not drawn', () => {
  it('go to the folded row or the "+N more" button that holds them, and say so in words', () => {
    const cards = [
      ...Array.from({ length: 9 }, (_, i) => card(`m${i}`, `Many ${i}`, { at: at(1 + i) })),
      card('shown', 'Shown', { at: at(20) }),
    ];
    const area = areaOf(planOf(2, 0), cards, { docs: [doc('d1', 'Doc one'), doc('d2', 'Doc two'), doc('d3', 'Doc three')] });
    // The tallest canvas on which the documents are folded
    let nodes: BoardNode[] = [];
    for (let height = 900; height >= 300; height -= 10) {
      nodes = areaBoardLayout(area, { size: { width: 1100, height } });
      if (nodes.some((n) => n.id === 'lane:documents' && n.type === 'fold') && nodes.some((n) => n.id === 'lane:board:more')) break;
    }
    const folded = nodes.find((n) => n.id === 'lane:documents' && n.type === 'fold');
    const more = nodes.find((n) => n.id === 'lane:board:more');
    expect(folded && more).toBeTruthy();
    const edges = boardEdges(nodes, [
      { id: 'l1', from: 'shown', to: 'document:d1', by: 'u', at: at(1) },
      { id: 'l2', from: 'shown', to: 'm0', label: 'see', by: 'u', at: at(1) },
    ]);
    expect(edges.map((e) => e.target).sort()).toEqual(['lane:board:more', 'lane:documents']);
    const labels = edges.map((e) => e.ariaLabel as string);
    expect(labels.some((l) => /^Link from Shown to Documents \(3 more\)$/.test(l))).toBe(true);
    expect(labels.some((l) => /^Link from Shown to Not tied to a step \(\d+ more\): see$/.test(l))).toBe(true);
  });

  it('go to the page buttons when the card is on another page of the opened row', () => {
    const lots = Array.from({ length: 30 }, (_, i) => file(`p${i}`, `Page card ${i}`, { at: at(1 + i) }));
    const area = areaOf(planOf(2, 0), lots, { news: newsOf(1, 2) });
    const size = { width: 1100, height: 700 };
    const nodes = areaBoardLayout(area, { size, news: newsOf(1, 2), openRow: 'lane:board' });
    const pager = nodes.find((n) => n.type === 'pager') as BoardNode & { data: { holds: string[] } };
    expect(pager.data.holds.length).toBeGreaterThan(0);
    const hiddenId = pager.data.holds[0]!;
    expect(nodes.some((n) => n.id === hiddenId)).toBe(false);
    const elsewhere = area.repos[0]!.cards[0]!.id;
    const edges = boardEdges(nodes, [{ id: 'l', from: elsewhere, to: hiddenId, by: 'u', at: at(1) }]);
    expect(edges).toHaveLength(1);
    expect(edges[0]!.target).toBe('lane:board:pager');
    expect(edges[0]!.ariaLabel).toMatch(/^Link from api \(\d+ more\) to Not tied to a step \(\d+ more\)$/);
  });
});

describe('areaBoardLayout v2: the opened row, on the canvases the app really has', () => {
  // 706x474 is the 1100x700 window, 414x510 and 678x574 the narrow panes beside the chat, 886x574 a wide pane
  const sizes = [{ width: 706, height: 474 }, { width: 414, height: 510 }, { width: 678, height: 574 }, { width: 886, height: 574 }];
  const cards = [
    ...Array.from({ length: 12 }, (_, i) => file(`loose${i}`, `Loose picture ${i}`, { at: at(1 + i) })),
    ...Array.from({ length: 6 }, (_, i) => card(`now${i}`, `On the current step ${i}`, { step: 's0', at: at(10 + i) })),
    card('later', 'On a later step', { step: 's1', at: at(2) }),
  ];
  // An Area whose cards are tied to no step, so that row has the room, and one with a current step with cards and more rows under it
  const looseOnly = () => areaOf(planOf(1, 0), cards.slice(0, 12), { news: newsOf(1, 4) });
  const area = () => areaOf(planOf(2, 3, 1), cards, { docs: [doc('d1', 'Doc 1'), doc('d2', 'Doc 2'), doc('d3', 'Doc 3')], news: newsOf(1, 4) });

  it('never shows fewer things on a page than the row shows closed', () => {
    let compared = 0;
    for (const [size, a] of sizes.flatMap((size) => [area, looseOnly].map((make) => [size, make()] as const))) {
      const closed = areaBoardLayout(a, { size, news: newsOf(1, 4) });
      for (const row of areaRows(a, { size, news: newsOf(1, 4) })) {
        const itemIds = new Set(row.items.map((item) => item.id));
        const shown = closed.filter((n) => itemIds.has(n.id)).length;
        if (shown === 0) continue;
        const open = areaLayout(a, { size, news: newsOf(1, 4), openRow: row.id, page: 0 });
        const onPage = open.nodes.filter((n) => itemIds.has(n.id)).length;
        expect(onPage, `${row.id} at ${size.width}x${size.height}`).toBeGreaterThanOrEqual(shown);
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThanOrEqual(8);
  });

  it('puts the page buttons and "+N more" on the line of the row\'s header, not in a line of their own', () => {
    const size = sizes[0]!;
    const a = area();
    const closed = areaBoardLayout(a, { size, news: newsOf(1, 4) });
    const more = closed.find((n) => n.type === 'more')!;
    const moreHead = byId(closed, more.id.replace(/:more$/, ''));
    expect(more.position.y + more.height / 2).toBeCloseTo(moreHead.position.y + moreHead.height / 2);
    expect(moreHead.position.x + moreHead.width).toBeLessThanOrEqual(more.position.x);
    const open = areaLayout(a, { size, news: newsOf(1, 4), openRow: 'lane:board', page: 0 });
    const pager = open.nodes.find((n) => n.type === 'pager')!;
    const head = byId(open.nodes, 'lane:board');
    expect(pager.position.y + pager.height / 2).toBeCloseTo(head.position.y + head.height / 2);
    expect(head.position.x + head.width).toBeLessThanOrEqual(pager.position.x);
    expect(pager.position.x + pager.width).toBeLessThanOrEqual(areaStage(size).width);
    // no card shares the pager's line
    for (const n of open.nodes) if (n.type === 'file') expect(n.position.y).toBeGreaterThanOrEqual(head.position.y + head.height);
  });
});

describe('areaStage: things fill the line', () => {
  it('stretches the columns to the width of the line, between the least and the most a thing is drawn at', () => {
    for (const width of [414, 520, 706, 886, 1100, 1600, 1920]) {
      const stage = areaStage({ width, height: 700 });
      expect(stage.cardWidth).toBeGreaterThanOrEqual(ROW_SIZE.card);
      expect(stage.cardWidth).toBeLessThanOrEqual(ROW_SIZE.maxCard);
      const used = stage.columns * stage.cardWidth + (stage.columns - 1) * ROW_SIZE.gap;
      expect(used).toBeLessThanOrEqual(stage.width);
      // Without the cap, nothing is left over but the rounding
      if (stage.cardWidth < ROW_SIZE.maxCard) expect(stage.width - used).toBeLessThan(stage.columns);
    }
  });

  it('puts the buttons of the header line right after the header, so the keyboard reaches them before the things', () => {
    const size = { width: 706, height: 474 };
    const a = areaOf(planOf(2, 3, 1), Array.from({ length: 30 }, (_, i) => file(`tab${i}`, `Tab ${i}`, { at: at(1 + i) })), { news: newsOf(1, 4) });
    const closed = areaBoardLayout(a, { size, news: newsOf(1, 4) });
    const more = closed.find((n) => n.type === 'more')!;
    const pos = closed.findIndex((n) => n.id === more.id);
    expect(closed[pos - 1]!.id).toBe(more.id.replace(/:more$/, ''));
    const open = areaLayout(a, { size, news: newsOf(1, 4), openRow: 'lane:board', page: 0 }).nodes;
    const pagerAt = open.findIndex((n) => n.type === 'pager');
    expect(pagerAt).toBeGreaterThan(0);
    expect(open[pagerAt - 1]!.id).toBe('lane:board');
  });
});

describe('answersThatFit: the answers that are whole buttons on the one line of a waiting decision', () => {
  const four = ['Stay removed; the Board takes over', 'Bring back Code (uncommitted changes)', 'Bring back Code and Services', 'Bring back all three'];

  it('takes as many answers as fit whole, in order, and calls the ghost button "All answers…" when some did not', () => {
    const wide = answersThatFit(four, ROW_SIZE.decisionWidth);
    expect(wide.shown).toEqual(four.slice(0, wide.shown.length));
    expect(wide.shown.length).toBeGreaterThan(0);
    expect(wide.shown.length).toBeLessThan(four.length);
    expect(wide.hidden).toBe(four.length - wide.shown.length);
    expect(wide.ghost).toBe('All answers…');
    const roomy = answersThatFit(['UTC', 'Local time (browser)', 'Account setting'], ROW_SIZE.decisionWidth);
    expect(roomy).toEqual({ shown: ['UTC', 'Local time (browser)', 'Account setting'], hidden: 0, ghost: 'Other answer…' });
  });

  it('shows fewer on a narrower card, never reorders, and never shows an answer that does not fit in what is left', () => {
    let last = Infinity;
    for (const width of [720, 600, 500, 420, 340, 300]) {
      const { shown } = answersThatFit(four, width);
      expect(shown.length, `${width}`).toBeLessThanOrEqual(last);
      expect(shown, `${width}`).toEqual(four.filter((answer) => shown.includes(answer)));
      last = shown.length;
    }
    expect(answersThatFit(['UTC', 'Local time (browser)', 'Account setting'], 300).shown.length).toBeLessThan(3);
  });

  it('leaves an answer that could not fit even alone for the dialog, and goes on with the shorter ones after it', () => {
    const long = 'Yes, and also rewrite every export so that it streams, with the old files kept for a year';
    const fit = answersThatFit([long, 'Yes', 'No'], 420);
    expect(fit.shown).toEqual(['Yes', 'No']);
    expect(fit.hidden).toBe(1);
    expect(fit.ghost).toBe('All answers…');
  });

  it('counts CJK and emoji letters as about 1 em wide and accented Latin letters as capitals, so that they do not run under the ghost button', () => {
    // 12 letters: ~120 px of Latin lower case, ~170 px of Japanese or emoji, which is more than is left of a 300 px card
    const latin = 'abcdefghijkl';
    const cjk = 'はいそうしてくださいおねがい';
    const emoji = '👍👍👍👍👍👍👍👍👍👍👍👍';
    expect(answersThatFit([latin], 300).shown).toEqual([latin]);
    expect(answersThatFit([cjk], 300).shown).toEqual([]);
    expect(answersThatFit([emoji], 300).shown).toEqual([]);
    // accented letters are wider than the plain ones: it takes a wider card to show the same words with accents
    const room = (text: string) => { let width = 200; while (answersThatFit([text], width).shown.length === 0 && width < 800) width += 4; return width; };
    expect(room('ménage à trois été')).toBeGreaterThan(room('menage a trois ete'));
    expect(room(cjk)).toBeGreaterThan(room(latin));
  });

  it('uses rendered fractional widths when a platform font is wider than the estimate', () => {
    const options = ['🚀🚀🚀', 'Y', 'No'];
    const fit = answersThatFit(options, 500, { line: 300.25, buttons: [360.5, 45.25, 100.5], ghost: 90.25, gap: 6 });
    expect(fit).toEqual({ shown: ['Y', 'No'], hidden: 1, ghost: 'All answers…' });
    expect(answersThatFit(options, 500).shown).toContain(options[0]);
  });

  it('keeps measured buttons in order and never admits a partly fitting button', () => {
    const options = ['A', 'B', 'C'];
    expect(answersThatFit(options, 500, { line: 212.5, buttons: [60.25, 60.25, 20], ghost: 80, gap: 6 }))
      .toEqual({ shown: ['A', 'B'], hidden: 1, ghost: 'All answers…' });
    expect(answersThatFit(options, 500, { line: 212.49, buttons: [60.25, 60.25, 20], ghost: 80, gap: 6 }))
      .toEqual({ shown: ['A'], hidden: 2, ghost: 'All answers…' });
  });

  it('has no answers to show when there are no suggestions, and a ghost button for a free answer', () => {
    expect(answersThatFit([], 500)).toEqual({ shown: [], hidden: 0, ghost: 'Other answer…' });
  });
});

describe('the waiting frame', () => {
  it('is as tall as the cards, the footer and the check that it draws, at every count', () => {
    for (const shown of [0, 1, 2, 3]) for (const footer of [false, true]) for (const check of [false, true]) {
      // the frame's 2 px border, its 32 px head, 90 px a card, 28 px for "+N more", 8 px of padding and 37 px for the check: constants, not the function
      expect(waitingHeight(shown, footer, check), `${shown} ${footer} ${check}`).toBe(2 + 32 + shown * 90 + (footer ? 28 : 0) + 8 + (check ? 37 : 0));
    }
    expect(ROW_SIZE.decisionWidth).toBeGreaterThan(480);
  });

});


describe('the row that is not tied to a step: Media and Notes tabs', () => {
  const size = { width: 1280, height: 800 };
  const pictures = Array.from({ length: 38 }, (_, i) => file(`p${i}`, `Picture ${i}`, { at: at(1 + (i % 9)) }));
  const notes = [card('n0', 'Note 0', { at: at(20) }), card('n1', 'Note 1', { at: at(12) }), card('n2', 'Note 2', { at: at(11), pinned: true })];
  const area = (cards: BoardCard[]) => areaOf(planOf(2, 0), cards);
  const loose = (cards: BoardCard[]) => areaRows(area(cards), { size }).find((r) => r.id === 'lane:board')!;
  const drawn = (nodes: BoardNode[]) => nodes.filter((n) => n.type === 'note' || n.type === 'file').map((n) => n.id);

  it('splits the cards into Media (every file card) and Notes (the rest), none in neither, and says so in the folded summary', () => {
    const row = loose([...pictures, ...notes]);
    expect(row.tabs!.media).toHaveLength(38);
    expect(row.tabs!.notes.map((i) => i.id)).toEqual(['n2', 'n0', 'n1']);
    expect(row.items).toHaveLength(41);
    expect(row.summary).toBe('38 pictures and files · 3 notes');
    const header = byId(areaBoardLayout(area([...pictures, ...notes]), { size }), 'lane:board') as BoardNode & { data: { tabs: unknown; summary: string } };
    expect(header.data.tabs).toEqual({ active: 'notes', media: 38, notes: 3 });
    expect(header.data.summary).toBe('');
  });

  it('has no tabs with one kind only, and the row stays as it was', () => {
    for (const cards of [pictures, notes]) {
      const row = loose(cards);
      expect(row.tabs).toBeUndefined();
      expect(row.summary).toBe(`${cards.length} cards`);
      expect((byId(areaBoardLayout(area(cards), { size }), 'lane:board') as BoardNode & { data: { tabs?: unknown } }).data.tabs).toBeUndefined();
    }
  });

  it('starts on the tab that holds the newest card, and pinned cards stay first within their tab', () => {
    expect(loose([...pictures, ...notes]).tabs!.first).toBe('notes');
    expect(loose([...pictures, ...notes.map((n) => ({ ...n, at: at(1) }))]).tabs!.first).toBe('media');
    expect(drawn(areaBoardLayout(area([...pictures, ...notes]), { size, openRow: 'lane:board' }))).toEqual(['n2', 'n0', 'n1']);
  });

  it('lays out only the chosen tab, and "+N more" and the pager count that tab alone', () => {
    const a = area([...pictures, ...notes]);
    const closed = areaBoardLayout(a, { size, tab: 'media' });
    const shown = drawn(closed);
    expect(shown.length).toBeGreaterThan(0);
    expect(shown.every((id) => pictures.some((p) => p.id === id))).toBe(true);
    const more = byId(closed, 'lane:board:more') as BoardNode & { data: { count: number; holds: string[] } };
    expect(more.data.count).toBe(38 - shown.length);
    // the other tab's cards are held by the row too, so lines and "(N more)" still point at it
    expect(more.data.holds).toEqual(expect.arrayContaining(['n0', 'n1', 'n2']));
    expect(more.data.holds).toHaveLength(more.data.count + 3);
    const first = areaLayout(a, { size, tab: 'media', openRow: 'lane:board' });
    const pager = byId(first.nodes, 'lane:board:pager') as BoardNode & { data: { total: number; holds: string[]; from: number; to: number } };
    expect(pager.data.total).toBe(38);
    expect(pager.data.holds).toEqual(expect.arrayContaining(['n0', 'n1', 'n2']));
    // the notes tab has 3 cards: one page, no "+N more"
    const notesTab = areaLayout(a, { size, tab: 'notes', openRow: 'lane:board' });
    expect(notesTab.open!.pages).toBe(1);
    expect(notesTab.nodes.some((n) => n.id === 'lane:board:pager')).toBe(false);
    expect(drawn(areaBoardLayout(a, { size, tab: 'notes' })).sort()).toEqual(['n0', 'n1', 'n2']);
    expect(areaBoardLayout(a, { size, tab: 'notes' }).some((n) => n.id === 'lane:board:more')).toBe(false);
  });

  it('folded, a row has no tabs and holds both tabs', () => {
    const a = areaOf(planOf(2, 0), [...pictures, ...notes], { news: newsOf() });
    const nodes = areaBoardLayout(a, { size: { width: 1280, height: 800 }, news: newsOf(), openRow: 'lane:commits:api' });
    const fold = nodes.find((n) => n.id === 'lane:board')!;
    expect(fold.type).toBe('fold');
    const data = fold.data as { summary: string; holds: string[] };
    expect(data.summary).toBe('38 pictures and files · 3 notes');
    expect(data.holds).toHaveLength(41);
  });

  it('names the tab, the row and the page that hold a card', () => {
    const a = area([...pictures, ...notes]);
    expect(areaRowOf(a, { size }, 'n1')).toBe('lane:board');
    const note = areaPlace(a, { size }, 'n1')!;
    expect(note.tab).toBe('notes');
    const media = areaPlace(a, { size }, 'p37')!;
    expect(media.tab).toBe('media');
    expect(media.row === null ? true : media.row === 'lane:board').toBe(true);
    // the page is the page of that tab's layout
    if (media.row) {
      const nodes = areaLayout(a, { size, tab: 'media', openRow: media.row, page: media.page }).nodes;
      expect(drawn(nodes)).toContain('p37');
    }
    // a card of a row without tabs names no tab
    expect(areaPlace(area(pictures), { size }, 'p5')!.tab).toBeUndefined();
  });
});

describe('the uncommitted card in a repository commits row', () => {
  const pending = (files = 13, repoName = 'api') => [{ repoName, repoPath: '/r', files, additions: 120, deletions: 40, names: ['a.ts', 'b.ts', 'c.ts'], firstFile: 'src/a.ts' }];
  const withChanges = (changes: ReturnType<typeof pending> | undefined, opts: { current?: boolean } = {}) => {
    const area = areaOf(planOf(2, 1), [], { news: newsOf() });
    return { ...area, data: { ...area.data, current: opts.current ?? true }, ...(changes ? { uncommitted: changes } : {}) } as BoardArea;
  };
  const commitsRow = (area: BoardArea) => areaRows(area, { news: newsOf(), size: big }).find((r) => r.id === 'lane:commits:api')!;

  it('is first in the row of its repository, as its own kind of item, at the height of a commit', () => {
    const row = commitsRow(withChanges(pending()));
    expect(row.items.map((i) => i.type)).toEqual(['uncommitted', 'commit', 'commit', 'commit']);
    expect(row.items[0]!.height).toBe(ITEM_HEIGHT.commit);
    expect(row.items[0]!.data).toMatchObject({ title: '13 files changed', numbers: '+120 −40', names: ['a.ts', 'b.ts', 'c.ts'], firstFile: 'src/a.ts' });
    const nodes = areaBoardLayout(withChanges(pending()), { news: newsOf(), size: big });
    const node = nodes.find((n) => n.type === 'uncommitted')!;
    expect(node.height).toBe(ITEM_HEIGHT.commit);
    expect(nodes.find((n) => n.type === 'commit')!.height).toBe(node.height);
    expect(node.draggable).toBe(false);
  });

  it('is absent when the repository is clean, in an Area that is not the current one, and for a repository of another name', () => {
    expect(commitsRow(withChanges(undefined)).items.map((i) => i.type)).toEqual(['commit', 'commit', 'commit']);
    expect(commitsRow(withChanges(pending(), { current: false })).items.some((i) => i.type === 'uncommitted')).toBe(false);
    const other = areaRows(withChanges(pending(2, 'web')), { news: newsOf(), size: big });
    expect(other.find((r) => r.id === 'lane:commits:api')!.items.some((i) => i.type === 'uncommitted')).toBe(false);
  });

  it('is not counted as a commit in the summary, and a repository with no commits in the Area gets a row of its own for it', () => {
    const row = commitsRow(withChanges(pending()));
    expect(row.summary).toContain('13 files changed');
    expect(row.summary).toContain('3 new since you last looked');
    const plain = commitsRow(withChanges(undefined));
    expect(row.summary.endsWith(plain.summary)).toBe(true);
    const solo = areaRows(withChanges(pending(1, 'web')), { news: newsOf(), size: big }).find((r) => r.id === 'lane:commits:web')!;
    expect(solo.items.map((i) => i.type)).toEqual(['uncommitted']);
    expect(solo.summary).toBe('1 file changed');
  });

  it('starts the one-line summary of a folded commits row with the changes', () => {
    const crowded = areaOf(planOf(4, 3, 2), [
      ...Array.from({ length: 3 }, (_, i) => file(`f${i}`, `File ${i}`, { step: 's0', at: at(10 + i) })),
      file('t1', 'Tied one', { step: 's1', at: at(4) }), file('l1', 'Loose one'), file('l2', 'Loose two'),
    ], { docs: [doc('d1', 'Doc'), doc('d2', 'Doc two')], news: newsOf(2) });
    const area = { ...crowded, uncommitted: pending() } as BoardArea;
    let seen: string | undefined;
    for (let height = 1500; height >= 300 && seen === undefined; height -= 20) {
      const fold = areaBoardLayout(area, { news: newsOf(), size: { width: 1000, height } }).find((n) => n.type === 'fold' && n.id === 'lane:commits:api');
      if (fold) seen = (fold.data as { summary: string }).summary;
    }
    expect(seen).toBeDefined();
    expect(seen!.startsWith('13 files changed')).toBe(true);
  });
});
