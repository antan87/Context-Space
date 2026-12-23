import { describe, expect, it } from 'vitest';

import {
  buildQualifyingWorkspaceFileMap,
  buildWorkspaceFilesArea,
  classifyWorkspaceFile,
  extractStepFilePaths,
  FILES_AREA_ID,
  formatWorkspaceFileCounts,
  groupWorkspaceFiles,
  isOwnGeneratedFile,
  isWorkspaceFileNodeId,
  stepWorkspaceFileNodeId,
  workspaceFileToLaneCard,
  WORKSPACE_FILE_ROW_IDS,
} from './workspaceFilesArea.js';
import { buildBoardAreas } from './areas/build.js';
import { partitionOverviewTiers } from './overview/tiers.js';
import { areaCountItems, resolveCountTarget } from './boardCountNav.js';
import { areaBoardLayout, areaLayout, areaRows, areaStage } from './boardRows.js';
import { areaStory, storyPlace } from './areaStory.js';
import { buildBoardNav } from './boardNav.js';
import { collectAreaReaderTargets } from './boardReaderLayout.js';
import { isCardId, type BoardCard, type BoardFile } from './boardData.js';
import type { PlanFileView } from '../plan/planFile.js';
import type { DocumentCatalogItem } from '../documents/documentsCatalog.js';
import type { RepositoryDocumentRow } from '../documents/repositoryDocuments.js';

function catalogItem(path: string, title: string, overrides: Partial<DocumentCatalogItem> = {}): DocumentCatalogItem {
  const parts = path.split('/');
  return {
    path, name: parts.at(-1)!, folder: parts.slice(0, -1).join('/'), kind: 'markdown', size: 10,
    modifiedAt: '2026-11-12T11:00:00.000Z', title, excerpt: '', evidence: false, editable: true, ...overrides,
  };
}

function realFileCard(id: string, filePath: string, overrides: Partial<BoardCard> = {}): BoardCard {
  return {
    id,
    kind: 'file',
    path: filePath,
    title: filePath.split('/').pop() ?? filePath,
    createdAt: '2026-11-12T10:00:00.000Z',
    updatedAt: '2026-11-12T10:00:00.000Z',
    by: 'ai',
    x: 0,
    y: 0,
    ...overrides,
  } as BoardCard;
}

describe('workspaceFilesArea classification and exclusions', () => {
  it('classifies Documents, Pages, Pictures (including .svg) and ignores source/config files', () => {
    expect(classifyWorkspaceFile('PLAN.md')).toBe('documents');
    expect(classifyWorkspaceFile('docs/notes.txt')).toBe('documents');
    expect(classifyWorkspaceFile('specs/report.pdf')).toBe('documents');
    expect(classifyWorkspaceFile('pages/demo.html')).toBe('pages');
    expect(classifyWorkspaceFile('pages/legacy.HTM')).toBe('pages');
    expect(classifyWorkspaceFile('shots/one.png')).toBe('pictures');
    expect(classifyWorkspaceFile('shots/two.jpg')).toBe('pictures');
    expect(classifyWorkspaceFile('shots/three.jpeg')).toBe('pictures');
    expect(classifyWorkspaceFile('shots/four.gif')).toBe('pictures');
    expect(classifyWorkspaceFile('shots/five.webp')).toBe('pictures');
    expect(classifyWorkspaceFile('icons/logo.svg')).toBe('pictures');
    expect(classifyWorkspaceFile('src/index.ts')).toBeNull();
    expect(classifyWorkspaceFile('package.json')).toBeNull();
  });

  it('drops generated and ContextSpace files while keeping PLAN.md in', () => {
    expect(isOwnGeneratedFile('PLAN.md')).toBe(false);
    expect(isOwnGeneratedFile('docs/PLAN.md')).toBe(false);

    for (const generated of [
      'AGENTS.md',
      'CLAUDE.md',
      'WORKSPACE.md',
      'contextspace-board.json',
      'contextspace-work.json',
      'contextspace-knowledge.md',
      'contextspace-plan.json',
      'nexusflow-notes.md',
      '.agents/skills/review/SKILL.md',
      '.claude/skills/review/SKILL.md',
      '.claude/agents/helper.md',
      '.contextspace/notes.md',
      '.github/copilot-instructions.md',
      '.github/instructions/ts.instructions.md',
    ]) {
      expect(isOwnGeneratedFile(generated)).toBe(true);
    }
  });

  it('groups newest-first, deduplicates against real file cards, and respects excludePaths for WF2', () => {
    const files = [
      { path: 'AGENTS.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: 'CLAUDE.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: '.agents/skills/dev/SKILL.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: '.claude/notes.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: '.github/copilot-instructions.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: 'contextspace-knowledge.md', modifiedAt: '2026-11-12T12:00:00.000Z', size: 10 },
      { path: 'PLAN.md', modifiedAt: '2026-11-12T08:00:00.000Z', size: 120 },
      { path: 'docs/new.txt', modifiedAt: '2026-11-12T11:30:00.000Z', size: 50 },
      { path: 'docs/card-exists.md', modifiedAt: '2026-11-12T11:45:00.000Z', size: 40 },
      { path: 'docs/wf2-step-file.pdf', modifiedAt: '2026-11-12T11:50:00.000Z', size: 90 },
      { path: 'pages/older.html', modifiedAt: '2026-11-12T09:00:00.000Z', size: 200 },
      { path: 'pages/newer.htm', modifiedAt: '2026-11-12T11:00:00.000Z', size: 210 },
      { path: 'pics/p1.png', modifiedAt: '2026-11-12T09:00:00.000Z', size: 300 },
      { path: 'pics/p2.svg', modifiedAt: '2026-11-12T11:55:00.000Z', size: 300 },
      { path: 'pics/p3.webp', modifiedAt: '2026-11-12T10:30:00.000Z', size: 300 },
      { path: 'pics/p4.jpg', modifiedAt: '2026-11-12T11:40:00.000Z', size: 300 },
      { path: 'src/app.ts', modifiedAt: '2026-11-12T12:00:00.000Z', size: 100 },
    ];

    const grouped = groupWorkspaceFiles(files, {
      existingCards: [realFileCard('11111111-1111-4111-8111-111111111111', 'docs/card-exists.md')],
      excludePaths: ['docs/wf2-step-file.pdf'],
    });

    // PLAN.md and the knowledge file belong to "For the AI", which the Board's Artifacts card leaves out.
    expect(grouped.documents.map((f) => f.path)).toEqual(['docs/new.txt']);
    expect(grouped.documents[0]).toMatchObject({ name: 'new.txt', folder: 'docs' });
    expect(grouped.pages.map((f) => f.path)).toEqual(['pages/newer.htm', 'pages/older.html']);
    expect(grouped.pictures.map((f) => f.path)).toEqual(['pics/p2.svg', 'pics/p4.jpg', 'pics/p3.webp', 'pics/p1.png']);
    expect(grouped.pictures[0].fileType).toBe('image');
    expect(grouped.total).toBe(7);
  });

  it('builds summary Area data with non-zero counts and up to 3 newest pictures', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const area = buildWorkspaceFilesArea(
      [
        { path: 'PLAN.md', modifiedAt: '2026-11-12T10:00:00.000Z', size: 10 },
        { path: 'notes/brief.md', modifiedAt: '2026-11-12T10:00:00.000Z', size: 10 },
        { path: 'pics/a.png', modifiedAt: '2026-11-12T08:00:00.000Z', size: 10 },
        { path: 'pics/b.svg', modifiedAt: '2026-11-12T11:00:00.000Z', size: 10 },
        { path: 'pics/c.webp', modifiedAt: '2026-11-12T11:30:00.000Z', size: 10 },
        { path: 'pics/d.jpg', modifiedAt: '2026-11-12T11:45:00.000Z', size: 10 },
      ],
      { now },
    );

    expect(area).not.toBeNull();
    expect(area!.id).toBe(FILES_AREA_ID);
    expect(area!.kind).toBe('files');
    expect(area!.data.title).toBe('Artifacts');
    expect(area!.workspaceFiles!.documents.map((f) => f.path)).toEqual(['notes/brief.md']);
    expect(area!.data.pictures.map((p) => p.path)).toEqual(['pics/d.jpg', 'pics/c.webp', 'pics/b.svg']);
    expect(areaCountItems(area!.data).map((c) => c.label)).toEqual(['1 document', '4 pictures']);
    expect(resolveCountTarget(area!, 'documents')).toEqual({ rowId: 'row:ws:documents' });
    expect(resolveCountTarget(area!, 'pictures')).toEqual({ rowId: 'row:ws:pictures' });
  });
});

describe('the Artifacts card shows what Artifacts shows', () => {
  const now = Date.parse('2026-11-12T12:00:00.000Z');
  const recent: RepositoryDocumentRow[] = [
    { ...catalogItem('docs/MIGRATION.md', 'Migration guide', { modifiedAt: '2026-11-12T11:50:00.000Z' }), repo: 'ledger-sdk', repoPath: '/w/ledger-sdk' },
    { ...catalogItem('AGENTS.md', 'ledger-sdk', { modifiedAt: '2026-11-12T11:55:00.000Z' }), repo: 'ledger-sdk', repoPath: '/w/ledger-sdk' },
    { ...catalogItem('.claude/skills/x/SKILL.md', 'X', { modifiedAt: '2026-11-12T11:56:00.000Z' }), repo: 'ledger-sdk', repoPath: '/w/ledger-sdk' },
  ];
  const catalog = [
    catalogItem('PLAN.md', 'Plan'),
    catalogItem('contextspace-knowledge.md', 'Knowledge'),
    catalogItem('notes/rollout.md', 'Rollout notes', { modifiedAt: '2026-11-12T11:40:00.000Z' }),
    catalogItem('design/evidence/run.log', 'run.log', { evidence: true, kind: 'text' }),
  ];

  it('adds changed repository documents, titles from the catalog, and leaves out the AI group and evidence', () => {
    const grouped = groupWorkspaceFiles(
      ['PLAN.md', 'contextspace-knowledge.md', 'AGENTS.md', 'notes/rollout.md', 'design/evidence/run.log']
        .map((path) => ({ path, modifiedAt: '2026-11-12T11:00:00.000Z', size: 10 })),
      { catalog, repository: recent },
    );
    expect(grouped.documents.map((f) => [f.repo?.name ?? '', f.path, f.title])).toEqual([
      ['ledger-sdk', 'docs/MIGRATION.md', 'Migration guide'],
      ['', 'notes/rollout.md', 'Rollout notes'],
    ]);
    expect(grouped.pages).toEqual([]);
    expect(grouped.pictures).toEqual([]);
  });

  it('does not restore a workspace file missing from the latest listing using a stale catalog', () => {
    const grouped = groupWorkspaceFiles(
      [{ path: 'notes/remaining.md', modifiedAt: '2026-11-12T11:00:00.000Z', size: 10 }],
      { catalog: [...catalog, catalogItem('notes/remaining.md', 'Remaining notes')], repository: recent },
    );
    expect(grouped.documents.map(file => file.title)).toEqual(['Migration guide', 'Remaining notes']);
  });

  it('keeps a workspace document and a repository document with the same path apart', () => {
    const area = buildWorkspaceFilesArea([{ path: 'docs/MIGRATION.md', modifiedAt: '', size: 10 }], {
      now,
      catalog: [catalogItem('docs/MIGRATION.md', 'Migration guide')],
      repository: recent.slice(0, 1),
    })!;
    const ids = area.allMemberNodeIds;
    expect(new Set(ids).size).toBe(2);
    expect(ids).toContain('wsfile:docs/MIGRATION.md');
    expect(ids).toContain('repo-artifact:["ledger-sdk","docs/MIGRATION.md"]');
  });

  it('shows the title with the filename as secondary text and opens repository documents with their repository', () => {
    const listing = [{ path: 'notes/rollout.md', modifiedAt: '2026-11-12T11:40:00.000Z', size: 10 }];
    const [repoFile, workspaceFile] = groupWorkspaceFiles(listing, { catalog, repository: recent }).documents;
    const repoCard = workspaceFileToLaneCard(repoFile!, { id: 'r', height: 40, nowDate: new Date(now) });
    expect(repoCard.data).toMatchObject({ title: 'Migration guide', filename: 'ledger-sdk · docs/MIGRATION.md', repo: { name: 'ledger-sdk', path: '/w/ledger-sdk' } });
    const workspaceCard = workspaceFileToLaneCard(workspaceFile!, { id: 'w', height: 40, nowDate: new Date(now) });
    expect(workspaceCard.data).toMatchObject({ title: 'Rollout notes', filename: 'notes/rollout.md' });
    expect(workspaceCard.data).not.toHaveProperty('repo');
    const targets = collectAreaReaderTargets(buildWorkspaceFilesArea(listing, { now, catalog, repository: recent })!);
    expect(targets.map((t) => [t.title, t.repo?.name])).toEqual([['Migration guide', 'ledger-sdk'], ['Rollout notes', undefined]]);
  });
});

describe('buildBoardAreas and layout integration for Workspace files', () => {
  it('yields the Artifacts Area even when plan cards, assigned documents, and commits are empty', () => {
    const emptyBoard: BoardFile = { version: 1, cards: [] };
    const areas = buildBoardAreas({
      plan: undefined,
      documents: [],
      news: undefined,
      board: emptyBoard,
      workspaceFiles: [
        { path: 'PLAN.md', modifiedAt: '2026-11-12T11:00:00.000Z', size: 42 },
        { path: 'notes/brief.md', modifiedAt: '2026-11-12T11:00:00.000Z', size: 42 },
      ],
      now: Date.parse('2026-11-12T12:00:00.000Z'),
    });

    expect(areas.map((a) => ({ id: a.id, kind: a.kind, title: a.data.title }))).toEqual([
      { id: FILES_AREA_ID, kind: 'files', title: 'Artifacts' },
    ]);
  });

  it('has no Artifacts Area when the workspace holds only files for the AI', () => {
    const areas = buildBoardAreas({
      board: { version: 1, cards: [] },
      workspaceFiles: ['PLAN.md', 'contextspace-knowledge.md', 'AGENTS.md', '.agents/skills/dev/SKILL.md']
        .map((path) => ({ path, modifiedAt: '2026-11-12T11:00:00.000Z', size: 42 })),
      now: Date.parse('2026-11-12T12:00:00.000Z'),
    });
    expect(areas.map((a) => a.id)).toEqual([]);
  });

  it('places Workspace files after plan Areas and never displaces Current/Next-up Area', () => {
    const plan: PlanFileView = {
      source: '',
      title: 'Plan',
      overview: '',
      decisions: [],
      checkpoints: [
        {
          key: 'cp1',
          line: 1,
          title: 'First checkpoint',
          done: false,
          current: false,
          steps: [{ key: 's1', line: 2, text: 'Do step', done: false, kind: 'step', indent: 0, current: false }],
          questions: [],
        },
      ],
      looseSteps: [],
      errors: [],
    };
    const areas = buildBoardAreas({
      plan,
      documents: [],
      news: undefined,
      board: { version: 1, cards: [] },
      workspaceFiles: [{ path: 'notes/brief.md', modifiedAt: '2026-11-12T11:00:00.000Z', size: 42 }],
      now: Date.parse('2026-11-12T12:00:00.000Z'),
    });

    expect(areas.map((a) => a.id)).toEqual(['checkpoint:cp1', FILES_AREA_ID]);
    const tiers = partitionOverviewTiers(areas);
    expect(tiers.tier1.map((a) => a.id)).toEqual(['checkpoint:cp1']);
    expect(tiers.tier4.map((a) => a.id)).toEqual([FILES_AREA_ID]);
  });

  it('builds 3 newest-first read-only rows, reader targets, and a "+N more" overflow that opens Artifacts', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const pics = Array.from({ length: 8 }, (_, idx) => ({
      path: `pics/shot-${idx}.png`,
      modifiedAt: new Date(now - (8 - idx) * 60_000).toISOString(),
      size: 100,
    }));
    const areas = buildBoardAreas({
      plan: undefined,
      documents: [],
      news: undefined,
      board: { version: 1, cards: [] },
      workspaceFiles: [
        { path: 'docs/old.md', modifiedAt: new Date(now - 3 * 3_600_000).toISOString(), size: 10 },
        { path: 'PLAN.md', modifiedAt: new Date(now - 2 * 3_600_000).toISOString(), size: 10 },
        { path: 'pages/demo.html', modifiedAt: new Date(now - 1 * 3_600_000).toISOString(), size: 10 },
        ...pics,
      ],
      now,
    });
    const filesArea = areas[0];
    const rows = areaRows(filesArea, { now, size: { width: 960, height: 800 } });

    expect(rows.map((r) => r.title)).toEqual(['Documents', 'Pages', 'Pictures']);
    expect(rows[0].items.map((item) => (item.data as { path?: string }).path)).toEqual(['docs/old.md']);
    expect(rows[0].items[0].data).toMatchObject({ readOnly: true, folder: 'docs', age: '3 h ago' });
    for (const row of rows) {
      for (const item of row.items) {
        expect(isCardId(item.id)).toBe(false);
      }
    }
    expect(rows.map((row) => row.openArtifacts)).toEqual([true, true, true]);
    expect(rows[2].items[0].data).toMatchObject({ path: 'pics/shot-7.png' });

    const targets = collectAreaReaderTargets(filesArea);
    expect(targets.map((t) => t.path)).toEqual([
      'docs/old.md',
      'pages/demo.html',
      ...pics.slice().reverse().map((p) => p.path),
    ]);

    const catSections = buildBoardNav(areas, { mode: 'category' });
    const wsCategoryEntry = catSections.find((s) => s.id === 'category:areas')?.items.find((i) => i.areaId === FILES_AREA_ID);
    expect(wsCategoryEntry?.subtitle).not.toMatch(/steps/i);
    expect(wsCategoryEntry?.subtitle).toContain('1 document · 1 page · 8 pictures');

    const areaSections = buildBoardNav(areas, { mode: 'area' });
    const wsAreaSection = areaSections.find((s) => s.areaId === FILES_AREA_ID);
    expect(wsAreaSection?.items[0]?.title).toContain('1 document · 1 page · 8 pictures');
  });

  it('formats compact counts as docs/pages/pictures for tight overview cards', () => {
    expect(
      formatWorkspaceFileCounts({ documentCount: 88, pageCount: 12, pictureCount: 173 }, { compact: true }),
    ).toEqual(['88 docs', '12 pages', '173 pictures']);
    expect(
      formatWorkspaceFileCounts({ documentCount: 1, pageCount: 1, pictureCount: 1 }, { compact: true }),
    ).toEqual(['1 doc', '1 page', '1 picture']);
  });

  it('keeps Documents, Pages, and Pictures all open on the first screen across Split, Board, and pane sizes', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const docs = Array.from({ length: 40 }, (_, i) => ({
      path: `design/evidence/run-${Math.floor(i / 4)}/doc-${String(i + 1).padStart(2, '0')}.md`,
      modifiedAt: new Date(now - (i + 1) * 60_000).toISOString(),
      size: 200,
    }));
    const pages = Array.from({ length: 12 }, (_, i) => ({
      path: `pages/view-${String(i + 1).padStart(2, '0')}.html`,
      modifiedAt: new Date(now - (i + 1) * 120_000).toISOString(),
      size: 400,
    }));
    const pics = Array.from({ length: 60 }, (_, i) => ({
      path: `board-pictures/shot-${String(i + 1).padStart(2, '0')}.png`,
      modifiedAt: new Date(now - (i + 1) * 90_000).toISOString(),
      size: 800,
    }));

    const area = buildWorkspaceFilesArea(
      [
        { path: 'PLAN.md', modifiedAt: new Date(now - 10 * 86_400_000).toISOString(), size: 500 },
        ...docs,
        ...pages,
        ...pics,
      ],
      { now },
    )!;

    const viewports = [
      { name: '1280x800 Split', size: { width: 590, height: 716 } },
      { name: '1100x700 Split', size: { width: 500, height: 616 } },
      { name: '1440x900 Board', size: { width: 1350, height: 816 } },
      { name: '420x800 Pane', size: { width: 390, height: 716 } },
    ];

    for (const vp of viewports) {
      const stage = areaStage(vp.size);
      const nodes = areaBoardLayout(area, { now, size: vp.size });
      const folds = nodes.filter((n) => n.type === 'fold');
      expect(folds, `${vp.name} must not fold any row closed`).toHaveLength(0);

      const fileNodes = nodes.filter((n) => n.type === 'file');
      const docNodes = fileNodes.filter((n) => (n.data as { group?: string }).group === 'documents' || n.id.includes('/doc-'));
      const pageNodes = fileNodes.filter((n) => n.id.startsWith('wsfile:pages/'));
      const picNodes = fileNodes.filter((n) => n.id.startsWith('wsfile:board-pictures/'));

      expect(docNodes.length, `${vp.name} doc count`).toBeGreaterThanOrEqual(4);
      expect(docNodes.length, `${vp.name} doc count`).toBeLessThanOrEqual(6);
      expect(docNodes[0]?.id, `${vp.name} newest document first`).toBe('wsfile:design/evidence/run-0/doc-01.md');
      expect(fileNodes.some((n) => n.id === 'wsfile:PLAN.md'), `${vp.name} PLAN.md left out`).toBe(false);
      expect(docNodes[0]?.height, `${vp.name} compact doc height`).toBeLessThan(48);

      expect(pageNodes.length, `${vp.name} visible pages`).toBeGreaterThanOrEqual(1);
      expect(picNodes.length, `${vp.name} visible pictures`).toBeGreaterThanOrEqual(2);
      expect(picNodes[0]?.height, `${vp.name} pic thumbnail height`).toBeGreaterThanOrEqual(100);

      // All three "+N more" tiles are present when rows overflow.
      const moreIds = nodes.filter((n) => n.type === 'more').map((n) => n.id);
      expect(moreIds).toContain(`${WORKSPACE_FILE_ROW_IDS.documents}:more`);
      expect(moreIds).toContain(`${WORKSPACE_FILE_ROW_IDS.pages}:more`);
      expect(moreIds).toContain(`${WORKSPACE_FILE_ROW_IDS.pictures}:more`);

      // Fits inside one screen with zero overlaps.
      for (const n of nodes) {
        expect(n.position.x + (n.width ?? 0)).toBeLessThanOrEqual(stage.width);
        expect(n.position.y + (n.height ?? 0)).toBeLessThanOrEqual(stage.height);
      }
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          const a = nodes[i]!;
          const b = nodes[j]!;
          const overlapX = a.position.x < b.position.x + (b.width ?? 0) && a.position.x + (a.width ?? 0) > b.position.x;
          const overlapY = a.position.y < b.position.y + (b.height ?? 0) && a.position.y + (a.height ?? 0) > b.position.y;
          expect(overlapX && overlapY, `${vp.name} overlap ${a.id} vs ${b.id}`).toBe(false);
        }
      }
    }

    // Expanding Documents via openRow shows pages of remaining documents.
    const opened = areaLayout(area, {
      now,
      size: { width: 590, height: 716 },
      openRow: WORKSPACE_FILE_ROW_IDS.documents,
      page: 0,
    });
    expect(opened.open?.rowId).toBe(WORKSPACE_FILE_ROW_IDS.documents);
    expect(opened.nodes.filter((n) => n.type === 'file').length).toBeGreaterThan(6);
  });
});

describe('WF2 step-named files on step rows, Area counts/miniatures, and exclusions', () => {
  it('places step-named files on steps, excludes them and assigned documents from Workspace files, deduplicates per step, and updates Area counts and miniatures', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      waiting: [],
      changes: [],
      now: { key: 's1', by: 'claude', at: new Date(now - 60_000).toISOString() },
      steps: [],
      checkpoints: [
        {
          key: 'cp1',
          title: 'Checkpoint 1',
          done: false,
          steps: [
            {
              key: 's1',
              text: 'Packet: `design/packets/spec.md`, Page: ./pages/demo.html, Pic: `board-pictures/a.png` and `board-pictures/a.png`.',
              done: false,
            },
            {
              key: 's2',
              text: 'Also uses board-pictures/a.png and docs/real-on-s2.md and docs/real-on-s3.md.',
              done: false,
            },
            {
              key: 's3',
              text: 'Only named file docs/only-named.md',
              done: false,
            },
            {
              key: 's4',
              text: 'Done step with `board-pictures/done.png`',
              done: true,
            },
          ],
          decisions: [],
        },
      ],
    };

    const areas = buildBoardAreas({
      plan,
      documents: [
        {
          id: 'doc-assigned',
          title: 'Brief',
          role: 'design',
          status: 'approved',
          scope: { milestoneId: 'cp1' },
          summary: 'Assigned brief',
          filename: 'docs/brief.md',
          createdAt: new Date(now - 3_600_000).toISOString(),
          updatedAt: new Date(now - 3_600_000).toISOString(),
        },
      ],
      board: {
        revision: 1,
        positions: {},
        links: [],
        cards: [
          realFileCard('11111111-1111-4111-8111-111111111111', 'docs/real-on-s2.md', {
            area: 'checkpoint:cp1',
            step: 's2',
          }),
          // Real card on s3 for real-on-s3.md must NOT suppress real-on-s3.md on s2.
          realFileCard('22222222-2222-4222-8222-222222222222', 'docs/real-on-s3.md', {
            area: 'checkpoint:cp1',
            step: 's3',
          }),
        ],
      },
      workspaceFiles: [
        { path: 'PLAN.md', modifiedAt: new Date(now - 60_000).toISOString(), size: 100 },
        { path: 'design/packets/spec.md', modifiedAt: new Date(now - 120_000).toISOString(), size: 100 },
        { path: 'pages/demo.html', modifiedAt: new Date(now - 180_000).toISOString(), size: 100 },
        { path: 'board-pictures/a.png', modifiedAt: new Date(now - 240_000).toISOString(), size: 100 },
        { path: 'board-pictures/done.png', modifiedAt: new Date(now - 300_000).toISOString(), size: 100 },
        { path: 'board-pictures/leftover.png', modifiedAt: new Date(now - 360_000).toISOString(), size: 100 },
        { path: 'docs/real-on-s2.md', modifiedAt: new Date(now - 420_000).toISOString(), size: 100 },
        { path: 'docs/real-on-s3.md', modifiedAt: new Date(now - 480_000).toISOString(), size: 100 },
        { path: 'docs/only-named.md', modifiedAt: new Date(now - 540_000).toISOString(), size: 100 },
        { path: 'docs/brief.md', modifiedAt: new Date(now - 600_000).toISOString(), size: 100 },
      ],
      now,
    });

    const cp1 = areas.find((a) => a.id === 'checkpoint:cp1')!;
    const ws = areas.find((a) => a.id === FILES_AREA_ID)!;

    // The Artifacts Area keeps only board-pictures/leftover.png; PLAN.md is for the AI.
    expect(ws.workspaceFiles!.documents.map((f) => f.path)).toEqual([]);
    expect(ws.workspaceFiles!.pages).toEqual([]);
    expect(ws.workspaceFiles!.pictures.map((f) => f.path)).toEqual(['board-pictures/leftover.png']);

    // cp1 counts & miniatures include unique step-named files + real cards.
    // Unique pictures in cp1: a.png, done.png -> 2 pictures.
    // Unique non-picture files in cp1: spec.md, demo.html, real-on-s2.md (real), real-on-s3.md (real), only-named.md -> 5 files.
    expect(cp1.data.pictureCount).toBe(2);
    expect(cp1.data.fileCount).toBe(7);
    expect(cp1.data.pictures.map((p) => p.path)).toEqual(['board-pictures/a.png', 'board-pictures/done.png']);
    expect(areaCountItems(cp1.data).map((c) => c.label)).toEqual(['2 pictures', '5 files', '1 document']);
    expect(resolveCountTarget(cp1, 'pictures').stepKey).toBe('s1');

    // The story: s1, s2 and s3 (only named file, no real card) each hold their files; the done step holds its own; the brief is tied to no step.
    const story = areaStory(cp1, { now });
    const entry = (id: string) => story.entries.find((e) => e.id === id)!;
    expect(story.entries.filter((e) => e.kind === 'step').map((e) => e.id).sort()).toEqual(['row:step:s1', 'row:step:s2', 'row:step:s3', 'row:step:s4']);
    expect(entry('lane:board').sections!.map((section) => section.id)).toEqual(['lane:documents']);

    const s1Items = entry('row:step:s1').items;
    expect(s1Items.map((i) => (i.data as { path?: string }).path)).toEqual([
      'design/packets/spec.md',
      'pages/demo.html',
      'board-pictures/a.png',
    ]);
    for (const item of s1Items) {
      expect(item.data).toMatchObject({ readOnly: true });
      expect(isCardId(item.id)).toBe(false);
    }

    // s2 has real-on-s2.md once (real card wins), plus step-named a.png and real-on-s3.md.
    const s2Items = entry('row:step:s2').items;
    expect(s2Items.map((i) => (i.data as { path?: string }).path)).toEqual([
      'docs/real-on-s2.md',
      'board-pictures/a.png',
      'docs/real-on-s3.md',
    ]);
    expect(s2Items[0]!.id).toBe('11111111-1111-4111-8111-111111111111');
    expect(isCardId(s2Items[0]!.id)).toBe(true);

    // The done step holds done.png, shown when the step is.
    expect(entry('row:step:s4').done).toBe(true);
    expect(entry('row:step:s4').items.some((n) => n.type === 'file' && (n.data as { path?: string }).path === 'board-pictures/done.png')).toBe(true);

    // Reader targets include step-named files for [ / ] navigation.
    const targets = collectAreaReaderTargets(cp1);
    expect(targets.map((t) => t.path)).toContain('design/packets/spec.md');
    expect(targets.map((t) => t.path)).toContain('pages/demo.html');
    expect(targets.map((t) => t.path)).toContain('board-pictures/done.png');
  });

  it('keeps the Now step on the first screen when many steps name files', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const steps = Array.from({ length: 12 }, (_, idx) => ({
      key: `s${idx + 1}`,
      text: `Step ${idx + 1} produces \`board-pictures/shot-${idx + 1}.png\``,
      done: false,
    }));
    const files = Array.from({ length: 12 }, (_, idx) => ({
      path: `board-pictures/shot-${idx + 1}.png`,
      modifiedAt: new Date(now - (idx + 1) * 60_000).toISOString(),
      size: 100,
    }));
    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      waiting: [],
      changes: [],
      now: { key: 's1', by: 'claude', at: new Date(now - 30_000).toISOString() },
      steps: [],
      checkpoints: [{ key: 'cp1', title: 'Many steps', done: false, steps, decisions: [] }],
    };
    const [cp1] = buildBoardAreas({
      plan,
      board: { revision: 1, positions: {}, links: [], cards: [] },
      workspaceFiles: files,
      now,
    });
    // The story arrives on the Now step, which shows its own picture; the other steps are entries of the list
    const story = areaStory(cp1!, { now });
    expect(story.arrival).toBe('row:step:s1');
    expect(story.groups[0]!.id).toBe('now');
    expect(story.entries.find((e) => e.id === 'row:step:s1')!.items.map((i) => (i.data as { path?: string }).path)).toEqual(['board-pictures/shot-1.png']);
    expect(story.entries.filter((e) => e.kind === 'step')).toHaveLength(12);
  });

  it('extracts backticked, plain, and markdown-linked relative paths while ignoring URLs, case mismatches, and unknown files', () => {
    const map = buildQualifyingWorkspaceFileMap([
      { path: 'design/packets/spec.md', modifiedAt: '2026-11-12T10:00:00.000Z', size: 10 },
      { path: 'Docs/UpperCase.md', modifiedAt: '2026-11-12T10:01:00.000Z', size: 10 },
      { path: 'board-pictures/a.png', modifiedAt: '2026-11-12T10:02:00.000Z', size: 10 },
      { path: 'pages/demo.html', modifiedAt: '2026-11-12T10:03:00.000Z', size: 10 },
      { path: 'README.md', modifiedAt: '2026-11-12T10:04:00.000Z', size: 10 },
      { path: 'AGENTS.md', modifiedAt: '2026-11-12T10:05:00.000Z', size: 10 },
    ]);

    const stepText = [
      'Start with `design/packets/spec.md`, then inspect ./board-pictures/a.png.',
      'Also read [Demo](pages/demo.html), check Docs/UpperCase.md; ignore docs/uppercase.md,',
      'ignore https://example.com/design/packets/spec.md, ignore spec.md (basename only),',
      'ignore docs/missing.md and AGENTS.md, mention README.md and `design/packets/spec.md` again.',
    ].join(' ');

    const extracted = extractStepFilePaths(stepText, map);
    expect(extracted.map((f) => f.path)).toEqual([
      'design/packets/spec.md',
      'board-pictures/a.png',
      'pages/demo.html',
      'Docs/UpperCase.md',
      'README.md',
    ]);
  });

  it('resolves overview count targets and areaPlace for open and done step-named files with non-card IDs', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      waiting: [],
      changes: [],
      steps: [],
      checkpoints: [
        {
          key: 'cp1',
          title: 'Step targets',
          done: false,
          steps: [
            { key: 's-open', text: 'Inspect `design/spec.md` and `design/spec.md`', done: false },
            { key: 's-dup', text: 'Also reuse `design/spec.md`', done: false },
            { key: 's-done', text: 'Shipped `board-pictures/done.png`', done: true },
          ],
          decisions: [],
        },
      ],
    };

    const [cp1] = buildBoardAreas({
      plan,
      board: { revision: 1, positions: {}, links: [], cards: [] },
      workspaceFiles: [
        { path: 'design/spec.md', modifiedAt: '2026-11-12T11:00:00.000Z', size: 20 },
        { path: 'board-pictures/done.png', modifiedAt: '2026-11-12T11:30:00.000Z', size: 30 },
      ],
      now,
    });
    expect(cp1).toBeDefined();

    // Distinct IDs when two steps share a path; never recognized as persisted card IDs.
    const openId = stepWorkspaceFileNodeId('s-open', 'design/spec.md');
    const dupId = stepWorkspaceFileNodeId('s-dup', 'design/spec.md');
    expect(openId).not.toBe(dupId);
    expect(isWorkspaceFileNodeId(openId)).toBe(true);
    expect(isCardId(openId)).toBe(false);

    // Unique step-named file counts once at Area level even when named on two steps.
    expect(cp1!.data.fileCount).toBe(2);
    expect(cp1!.data.pictureCount).toBe(1);

    const picTarget = resolveCountTarget(cp1!, 'pictures');
    expect(picTarget).toEqual({
      rowId: 'row:done',
      stepKey: 's-done',
      cardId: stepWorkspaceFileNodeId('s-done', 'board-pictures/done.png'),
    });
    const docTarget = resolveCountTarget(cp1!, 'files');
    expect(docTarget).toEqual({
      rowId: 'row:step:s-open',
      stepKey: 's-open',
      cardId: openId,
    });

    // The story places the done step-named file on its done step, so a jump keeps that step and shows it.
    const story = areaStory(cp1!, { now });
    expect(storyPlace(story, picTarget.cardId!, cp1!.id)).toBe('row:step:s-done');
    expect(storyPlace(story, docTarget.rowId!, cp1!.id)).toBe('row:step:s-open');
  });

  it('never treats root PLAN.md as step-named, keeping it out of Artifacts and out of step rows', () => {
    const now = Date.parse('2026-11-12T12:00:00.000Z');
    const map = buildQualifyingWorkspaceFileMap([
      { path: 'PLAN.md', modifiedAt: new Date(now - 600_000).toISOString(), size: 100 },
      { path: 'docs/PLAN.md', modifiedAt: new Date(now - 120_000).toISOString(), size: 80 },
      { path: 'board-pictures/a.png', modifiedAt: new Date(now - 60_000).toISOString(), size: 90 },
    ]);

    expect(
      extractStepFilePaths(
        'Check PLAN.md, `./PLAN.md`, (PLAN.md, and [plan](/PLAN.md)); also docs/PLAN.md and board-pictures/a.png.',
        map,
      ).map((f) => f.path),
    ).toEqual(['docs/PLAN.md', 'board-pictures/a.png']);

    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      waiting: [],
      changes: [],
      now: { key: 's1', by: 'claude', at: new Date(now - 30_000).toISOString() },
      steps: [],
      checkpoints: [
        {
          key: 'cp1',
          title: 'Plan mentions',
          done: false,
          steps: [
            { key: 's1', text: 'Build board from PLAN.md and `board-pictures/a.png`.', done: false },
            { key: 's2', text: 'Only mentions (PLAN.md, `./PLAN.md`) in text.', done: false },
            { key: 's3', text: 'Done step updating PLAN.md.', done: true },
          ],
          decisions: [],
        },
      ],
    };

    const areas = buildBoardAreas({
      plan,
      board: { revision: 1, positions: {}, links: [], cards: [] },
      workspaceFiles: [
        { path: 'PLAN.md', modifiedAt: new Date(now - 600_000).toISOString(), size: 100 },
        { path: 'docs/other.md', modifiedAt: new Date(now - 30_000).toISOString(), size: 50 },
        { path: 'board-pictures/a.png', modifiedAt: new Date(now - 60_000).toISOString(), size: 90 },
      ],
      now,
    });

    const cp1 = areas.find((a) => a.id === 'checkpoint:cp1')!;
    const ws = areas.find((a) => a.id === FILES_AREA_ID)!;

    expect(ws.workspaceFiles!.documents.map((f) => f.path)).toEqual(['docs/other.md']);
    expect(cp1.stepFiles?.s1?.map((f) => f.path)).toEqual(['board-pictures/a.png']);
    expect(cp1.stepFiles?.s2).toBeUndefined();
    expect(cp1.stepFiles?.s3).toBeUndefined();

    // s2 only mentions PLAN.md, so it holds nothing.
    const story = areaStory(cp1, { now });
    expect(story.entries.find((e) => e.id === 'row:step:s1')!.items.map((i) => (i.data as { path?: string }).path)).toEqual(['board-pictures/a.png']);
    expect(story.entries.find((e) => e.id === 'row:step:s2')!.items).toEqual([]);
    expect(cp1.allMemberNodeIds.some((id) => id.endsWith(':PLAN.md'))).toBe(false);
  });

  it('names step and workspace pictures by themselves (no folder or extension) and attaches step metadata', () => {
    const now = Date.parse('2026-11-26T12:00:00.000Z');
    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      now: null,
      changes: [],
      steps: [],
      checkpoints: [
        {
          key: 'cp-docs',
          title: 'Documents',
          done: false,
          steps: [
            {
              key: 'dc2',
              text: 'DC2: Add, upload and write documents in place (`63491df`, pushed, 26 Nov) [details](design/evidence/dc2/README.md) Packet: `design/packets/dc2.md`. Pictures: `board-pictures/dc2-conflict-1440-board-dark.png`, `board-pictures/dc2-preview-1440-board-dark.png`',
              done: false,
            },
          ],
          decisions: [],
        },
      ],
    };

    const areas = buildBoardAreas({
      plan,
      board: { revision: 1, positions: {}, links: [], cards: [] },
      workspaceFiles: [
        { path: 'board-pictures/dc2-conflict-1440-board-dark.png', modifiedAt: new Date(now - 60_000).toISOString(), size: 120 },
        { path: 'board-pictures/dc2-preview-1440-board-dark.png', modifiedAt: new Date(now - 120_000).toISOString(), size: 120 },
        { path: 'board-pictures/unmentioned.png', modifiedAt: new Date(now - 180_000).toISOString(), size: 90 },
        { path: 'root-shot.png', modifiedAt: new Date(now - 240_000).toISOString(), size: 80 },
      ],
      now,
    });

    const cpDocs = areas.find((a) => a.id === 'checkpoint:cp-docs')!;
    const ws = areas.find((a) => a.id === FILES_AREA_ID)!;

    expect(cpDocs.data.pictures[0]).toMatchObject({
      path: 'board-pictures/dc2-conflict-1440-board-dark.png',
      alt: 'dc2-conflict-1440-board-dark · DC2: Add, upload and write documents in place',
      title: 'dc2-conflict-1440-board-dark',
      card: 'wsfile:step:dc2:board-pictures/dc2-conflict-1440-board-dark.png',
      stepKey: 'dc2',
      text: 'In step: DC2: Add, upload and write documents in place',
    });

    expect(ws.data.pictures[0]).toMatchObject({
      path: 'board-pictures/unmentioned.png',
      alt: 'unmentioned',
      title: 'unmentioned',
      card: 'wsfile:board-pictures/unmentioned.png',
      text: 'In folder: board-pictures',
    });
    expect(ws.data.pictures[1]).toMatchObject({
      path: 'root-shot.png',
      alt: 'root-shot',
      title: 'root-shot',
      card: 'wsfile:root-shot.png',
      text: 'Workspace root',
    });

    const stepCard = areaStory(cpDocs, { now }).entries
      .flatMap((e) => e.items)
      .find((item) => item.id === 'wsfile:step:dc2:board-pictures/dc2-conflict-1440-board-dark.png');
    expect(stepCard?.data).toMatchObject({
      title: 'dc2-conflict-1440-board-dark',
      text: 'In step: DC2: Add, upload and write documents in place',
    });
  });

  it('PX1 fix1: drops stale card.step from overview pictures and loose Area file cards when the step no longer exists', () => {
    const now = Date.parse('2026-11-27T05:00:00.000Z');
    const plan: PlanFileView = {
      file: 'PLAN.md',
      source: 'file',
      title: 'Plan',
      intro: '',
      sections: [],
      decisions: [],
      now: null,
      changes: [],
      steps: [],
      checkpoints: [
        {
          key: 'cp-done',
          title: 'Real work checkpoint',
          done: true,
          steps: [{ key: 'existing-step', text: 'Existing step', done: true }],
          decisions: [],
        },
      ],
    };

    const areas = buildBoardAreas({
      plan,
      board: {
        revision: 1,
        positions: {},
        links: [],
        cards: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            kind: 'file',
            path: 'board-pictures/commit-reader.png',
            title: 'Commit reader',
            description: 'board-pictures',
            area: 'checkpoint:cp-done',
            step: 'deleted-step-key',
            pinned: false,
            archived: false,
            by: 'claude',
            at: new Date(now - 60_000).toISOString(),
            updatedBy: 'claude',
            updatedAt: new Date(now - 60_000).toISOString(),
          },
        ],
      },
      workspaceFiles: [],
      now,
    });

    const cpDone = areas.find((a) => a.id === 'checkpoint:cp-done')!;
    expect(cpDone.data.pictures[0]).toMatchObject({
      path: 'board-pictures/commit-reader.png',
      title: 'Commit reader',
      alt: 'Commit reader',
      text: 'Real work checkpoint',
    });
    expect(cpDone.data.pictures[0]!.stepKey).toBeUndefined();

    const looseCard = areaRows(cpDone, { now, size: { width: 1200, height: 900 } })
      .find((r) => r.id === 'lane:board')?.items[0];
    expect((looseCard?.data as { step?: string } | undefined)?.step).toBeUndefined();
  });
});
