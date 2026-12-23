import { createElement, type ComponentType, type ReactNode } from 'react';
import { ReactFlowProvider, type Node, type NodeProps } from '@xyflow/react';
import { BoardAnswerCard } from './AnswerCard.js';
import { BoardArea, BoardAreaFold, BoardAreaMini, BoardAreaRow } from './AreaCards.js';
import { BoardCheckpoint, BoardLane } from './CheckpointCards.js';
import { BoardCommit, BoardPlaceholder, BoardUncommitted } from './CommitCards.js';
import { BoardDocument } from './DocumentCard.js';
import { BoardFile } from './FileCard.js';
import { BoardFoldRow, BoardMoreTile, BoardPager } from '../rows/RowControls.js';
import { BoardNote } from './NoteCard.js';
import { BoardRowHead } from '../rows/RowHead.js';
import { BoardActionsContext, BoardReadingContext, type BoardActions } from '../boardActions.js';
import { CommitNotesContext, type CommitNoteEntry } from '../commitNotes.js';
import type { AreaCountItem } from '../boardCountNav.js';
import type { AreaFoldNode, AreaMiniNode, AreaNode, AreaRowNode } from '../areas/types.js';
import type {
  AnswerNode,
  CheckpointNode,
  CommitNode,
  DocumentNode,
  FileNode,
  FoldNode,
  LaneNode,
  MoreNode,
  NoteNode,
  PagerNode,
  PlaceholderNode,
  RowHeadNode,
  UncommittedNode,
} from '../boardLayout.js';

/**
 * One card of every kind the Board draws, in the states it has: the data the golden markup test (`cardMarkup.test.tsx`) renders,
 * and the design page (`pages/DesignPage.tsx`) draws. Fixture data only: nothing here reads or writes the server.
 *
 * The first 44 (`BASE_KEYS`) are the golden test's own and must not change (its snapshots pin what they render). The
 * rest (`EXTRA_KEYS`) are variants only the design page shows: pinned, reading, archived and long text where the base has none.
 */

/** The wall clock the golden test fixes, and the one the page uses is the real one: every time in a fixture is an offset from it. */
export const FIXED_NOW = new Date('2026-11-17T12:00:00.000Z');

/** When the fixtures say things were made, from `now`: 10 min ago, 5 min ago, and 2 min ago. */
export function fixtureTimes(now: Date) {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  return { created: ago(10), updated: ago(5), commit: ago(2) };
}

/** The Board's actions, every one a no-op: a press on a card does nothing, and nothing is sent to the server. */
export const FIXTURE_ACTIONS: BoardActions = {
  workspaceId: 'ws-snap',
  workspacePath: '/workspace/demo',
  openInReader: () => {},
  openCode: () => {},
  toggleGroup: () => {},
  keepFocus: () => {},
  toggleRow: () => {},
  setRowPage: () => {},
  setRowTab: () => {},
  openArea: () => {},
  openStep: () => {},
  openCount: () => {},
  selectThread: () => {},
  answerDecision: async () => true,
  toggleStep: async () => true,
  setNow: async () => true,
  nowKeys: new Set(['step-now', 'step-open']),
  nowKey: 'step-now',
  runCheck: async () => true,
  updateNote: async () => true,
  askInCLI: () => {},
  activeAreaTitle: 'Safety net',
  availableAreas: [{ id: 'checkpoint:cp-1', title: 'Safety net' }],
};

/** A small picture drawn in the page itself (an SVG data URL), so the picture cards of the design page show an image and ask the server for none. */
export const FIXTURE_PICTURE = `data:image/svg+xml;utf8,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180" viewBox="0 0 320 180">'
  + '<rect width="320" height="180" fill="rgb(226,232,240)"/><rect x="24" y="24" width="272" height="20" rx="4" fill="rgb(148,163,184)"/>'
  + '<rect x="24" y="60" width="120" height="96" rx="4" fill="rgb(100,116,139)"/><rect x="160" y="60" width="136" height="44" rx="4" fill="rgb(148,163,184)"/>'
  + '<rect x="160" y="112" width="136" height="44" rx="4" fill="rgb(203,213,225)"/></svg>',
)}`;

/** The actions the design page gives its cards: the same no-ops, and the picture above for every picture (the Board's file route is not asked), and an "Add step" that adds nothing (the checkpoint card's form would otherwise write to the plan itself). */
export const PAGE_ACTIONS: BoardActions = { ...FIXTURE_ACTIONS, pictureUrl: () => FIXTURE_PICTURE, addStep: async () => true };

/** The notes on the commit the commit card marks. */
export function fixtureCommitNotes(now: Date): CommitNoteEntry[] {
  return [
    {
      id: 'note-on-commit',
      repo: 'NexusFlow',
      sha: 'abc1234',
      title: 'Verified snapshot determinism',
      body: 'Checked with fake timers.',
      by: 'claude',
      at: fixtureTimes(now).created,
    },
  ];
}

/** What a card needs from the page around it on the Board: the actions, the card being read, and the notes on commits. */
export function CardContexts({ now, reading = null, actions = FIXTURE_ACTIONS, children }: { now: Date; reading?: string | null; actions?: BoardActions; children: ReactNode }) {
  return createElement(
    BoardActionsContext.Provider,
    { value: actions },
    createElement(
      BoardReadingContext.Provider,
      { value: reading },
      createElement(CommitNotesContext.Provider, { value: fixtureCommitNotes(now) }, children),
    ),
  );
}

/** `CardContexts` inside a React Flow provider, for a card drawn on its own (the golden test draws them this way). */
export function CardProviders({ now, reading = null, children }: { now: Date; reading?: string | null; children: ReactNode }) {
  return createElement(ReactFlowProvider, null, createElement(CardContexts, { now, reading, children }));
}

export function nodeProps<TNode extends Node>(
  id: string,
  type: TNode['type'],
  data: TNode['data'],
  size?: { width?: number; height?: number },
): NodeProps<TNode> {
  return {
    id,
    data,
    type: (type ?? '') as NonNullable<TNode['type']>,
    selected: false,
    zIndex: 1,
    isConnectable: false,
    positionAbsoluteX: 0,
    positionAbsoluteY: 0,
    dragging: false,
    draggable: false,
    selectable: false,
    deletable: false,
    ...size,
  } as NodeProps<TNode>;
}

/** A card to draw: which kind it is, the component and its props, and the id of the card the reader shows (when it is this one). */
export interface CardFixture {
  key: string;
  /** The node kind in `OVERVIEW_NODE_TYPES` or `AREA_NODE_TYPES`. */
  kind: string;
  Component: ComponentType<NodeProps>;
  props: NodeProps;
  reading: string | null;
}

function fx<TNode extends Node>(
  key: string,
  kind: string,
  Component: ComponentType<NodeProps<TNode>>,
  props: NodeProps<TNode>,
  reading: string | null = null,
): CardFixture {
  return { key, kind, Component: Component as unknown as ComponentType<NodeProps>, props: props as unknown as NodeProps, reading };
}

/** The same card with some of its data changed, under a new key (and its own id, so ids stay unique on one page). */
function variant(fixtures: CardFixture[], from: string, key: string, data: Record<string, unknown>, options: { reading?: boolean } = {}): CardFixture {
  const base = fixtures.find((fixture) => fixture.key === from);
  if (!base) throw new Error(`No fixture ${from}`);
  const id = `${base.props.id}~${key}`;
  return {
    ...base,
    key,
    props: { ...base.props, id, data: { ...(base.props.data as Record<string, unknown>), ...data } } as NodeProps,
    reading: options.reading ? id : null,
  };
}

/** The news lines of a Tier 3 Area, as the golden test always wrote them (no `count`, which the cards do not draw). */
const NEWS_ITEMS = [
  { kind: 'commits', label: '2 commits', actionLabel: 'Open 2 new commits' },
  { kind: 'notes', label: '1 note', actionLabel: 'Open 1 new note' },
] as unknown as AreaCountItem[];
const QUESTION_ITEM = { kind: 'question', label: '1 question', actionLabel: 'Open 1 question' } as unknown as AreaCountItem;

const LONG_TITLE = 'A title that goes on well past what one line of a card can hold, so that it has to be cut where the card ends';
const LONG_TEXT = 'This text is long on purpose. It says what the card is about in more words than fit, with **bold words**, `inline code` and a second sentence, so the card must cut it and keep its footer in place. '.repeat(3).trim();

/** The golden test's cards, in the order of its file. */
export function baseFixtures(now: Date): CardFixture[] {
  const at = fixtureTimes(now);
  return [
    fx('area.default', 'area', BoardArea,
      nodeProps<AreaNode>('checkpoint:cp-1', 'area', {
        kind: 'checkpoint',
        title: 'DS1: the test safety net',
        done: false,
        current: true,
        nowSet: true,
        focusSource: 'set',
        focusStep: 'step-now',
        openSteps: [
          { key: 'step-now', text: 'Pin **every card** markup', done: false },
          { key: 'step-next', text: 'Add fix-specs helper', done: false },
        ],
        stepsDone: 1,
        stepsTotal: 3,
        waitingCount: 1,
        noteCount: 2,
        fileCount: 1,
        pictureCount: 1,
        documentCount: 1,
        commitCount: 2,
        archivedCount: 0,
        pictures: [{ path: 'board-pictures/preview.png', alt: 'Board preview' }],
        fresh: true,
        freshKey: 'cp-1-fresh',
      })),
    fx('areaRow.default', 'areaRow', BoardAreaRow,
      nodeProps<AreaRowNode>(
        'checkpoint:cp-2',
        'areaRow',
        {
          kind: 'checkpoint',
          title: 'Design module',
          done: false,
          current: false,
          nowSet: false,
          tier: 3,
          stepsDone: 2,
          stepsTotal: 4,
          waitingCount: 0,
          noteCount: 1,
          fileCount: 0,
          pictureCount: 0,
          documentCount: 0,
          commitCount: 2,
          archivedCount: 0,
          pictures: [],
          newsSummary: '2 commits, 1 note',
          newsItems: NEWS_ITEMS,
          questionItem: QUESTION_ITEM,
          questionTarget: 'question:q1.md',
          fresh: true,
          freshKey: 'cp-2-fresh',
        },
        { width: 480 },
      )),
    fx('areaMini.checkpointMini', 'areaMini', BoardAreaMini,
      nodeProps<AreaMiniNode>(
        'checkpoint:cp-3',
        'areaMini',
        {
          kind: 'checkpoint',
          title: 'Card frame extraction',
          done: false,
          current: true,
          nowSet: false,
          focusSource: 'plan',
          tier: 4,
          nextOpenStep: 'Extract CardFrame component',
          stepsDone: 1,
          stepsTotal: 4,
          waitingCount: 1,
          waitingQuestion: 'Keep shadow on compact cards?',
          noteCount: 1,
          fileCount: 0,
          pictureCount: 1,
          documentCount: 0,
          commitCount: 0,
          archivedCount: 0,
          pictures: [{ path: 'board-pictures/mini.png', alt: 'Mini preview' }],
          fresh: false,
        },
        { width: 240, height: 100 },
      )),
    fx('areaMini.questionsMini', 'areaMini', BoardAreaMini,
      nodeProps<AreaMiniNode>(
        'question:how-cards-render.md',
        'areaMini',
        {
          kind: 'questions',
          title: 'How do cards render?',
          done: false,
          current: false,
          nowSet: false,
          stepsDone: 0,
          stepsTotal: 0,
          waitingCount: 0,
          noteCount: 0,
          fileCount: 0,
          pictureCount: 0,
          documentCount: 0,
          commitCount: 0,
          archivedCount: 0,
          pictures: [],
          preview: 'With renderToStaticMarkup and fixed snapshots.',
          answerCounts: { parts: 3, code: 2, pictures: 0, changed: 1 },
          fresh: true,
          freshKey: 'q-fresh',
        },
        { width: 240, height: 100 },
      )),
    fx('areaMini.newsMini', 'areaMini', BoardAreaMini,
      nodeProps<AreaMiniNode>(
        'checkpoint:cp-news',
        'areaMini',
        {
          kind: 'checkpoint',
          title: 'Recent fixes',
          done: false,
          current: false,
          nowSet: false,
          tier: 3,
          stepsDone: 2,
          stepsTotal: 3,
          waitingCount: 0,
          noteCount: 1,
          fileCount: 0,
          pictureCount: 0,
          documentCount: 0,
          commitCount: 2,
          archivedCount: 0,
          pictures: [],
          newsSummary: '2 commits, 1 note',
          newsItems: NEWS_ITEMS,
          questionItem: QUESTION_ITEM,
          questionTarget: 'question:q1.md',
          fresh: true,
          freshKey: 'cp-news-fresh',
        },
        { width: 260, height: 100 },
      )),
    fx('areaMini.filesMini', 'areaMini', BoardAreaMini,
      nodeProps<AreaMiniNode>(
        'files:workspace',
        'areaMini',
        {
          kind: 'files',
          title: 'Workspace files',
          done: false,
          current: false,
          nowSet: false,
          stepsDone: 0,
          stepsTotal: 0,
          waitingCount: 0,
          noteCount: 0,
          fileCount: 3,
          pictureCount: 2,
          pageCount: 1,
          documentCount: 3,
          commitCount: 0,
          archivedCount: 0,
          pictures: [{ path: 'board-pictures/thumb-1.png', alt: 'First preview' }],
          fresh: false,
        },
        { width: 260, height: 108 },
      )),
    fx('area.doneArea', 'area', BoardArea,
      nodeProps<AreaNode>('checkpoint:cp-done', 'area', {
        kind: 'checkpoint',
        title: 'Completed checkpoint',
        done: true,
        current: false,
        nowSet: false,
        stepsDone: 3,
        stepsTotal: 3,
        waitingCount: 0,
        noteCount: 0,
        fileCount: 0,
        pictureCount: 0,
        documentCount: 0,
        commitCount: 1,
        archivedCount: 0,
        pictures: [],
        preview: 'Everything checked cleanly.',
        fresh: false,
      })),
    fx('area.planArea', 'area', BoardArea,
      nodeProps<AreaNode>('plan:own', 'area', {
        kind: 'plan',
        title: 'Loose plan items',
        done: false,
        current: false,
        nowSet: false,
        stepsDone: 1,
        stepsTotal: 2,
        waitingCount: 0,
        noteCount: 1,
        fileCount: 0,
        pictureCount: 0,
        documentCount: 0,
        commitCount: 0,
        archivedCount: 0,
        pictures: [],
        fresh: false,
      })),
    fx('areaFold.collapsed', 'areaFold', BoardAreaFold,
      nodeProps<AreaFoldNode>('area:fold', 'areaFold', {
        count: 5,
        kind: 'done',
        waitingCount: 1,
        moreCount: 1,
        doneCount: 3,
        expanded: false,
      })),
    fx('areaFold.expanded', 'areaFold', BoardAreaFold,
      nodeProps<AreaFoldNode>('area:fold', 'areaFold', {
        count: 3,
        kind: 'done',
        expanded: true,
      })),
    fx('checkpoint.open', 'checkpoint', BoardCheckpoint,
      nodeProps<CheckpointNode>('checkpoint:cp-1', 'checkpoint', {
        kind: 'checkpoint',
        open: true,
        openHeight: 320,
        title: 'Safety net checkpoint',
        done: false,
        stepsDone: 1,
        stepsTotal: 3,
        steps: [
          { key: 'step-1', text: 'Update `affected-e2e.mjs`', done: true },
          { key: 'step-2', text: 'Snapshot **every** node kind', done: false },
        ],
        moreSteps: 1,
        waiting: [
          {
            key: 'dec-1',
            question: 'Which card style?',
            suggested: ['Precision', 'Soft'],
            detail: 'Suggested answers: Precision · Soft',
          },
        ],
        moreWaiting: 1,
        check: 'npm test',
        proof: { canProgress: true, lastVerificationSha: '9d75c15abcdef' },
        checkpointKey: 'cp-1',
      })),
    fx('checkpoint.folded', 'checkpoint', BoardCheckpoint,
      nodeProps<CheckpointNode>('checkpoint:cp-2', 'checkpoint', {
        kind: 'checkpoint',
        open: false,
        openHeight: 240,
        title: 'Folded checkpoint',
        done: true,
        stepsDone: 2,
        stepsTotal: 2,
        steps: [],
        moreSteps: 0,
        waiting: [],
        moreWaiting: 0,
      })),
    fx('checkpoint.waitingFrame', 'checkpoint', BoardCheckpoint,
      nodeProps<CheckpointNode>(
        'area:checkpoint:cp-1',
        'checkpoint',
        {
          kind: 'checkpoint',
          open: true,
          openHeight: 220,
          waitingOnly: true,
          rowId: 'row:waiting',
          waitingExpanded: false,
          title: 'Safety net checkpoint',
          done: false,
          stepsDone: 1,
          stepsTotal: 2,
          steps: [],
          moreSteps: 0,
          waiting: [
            {
              key: 'dec-compact',
              question: 'Keep 12 px minimum?',
              suggested: ['Yes', 'No'],
            },
          ],
          moreWaiting: 2,
          check: 'npm test',
          checkpointKey: 'cp-1',
        },
        { width: 420 },
      )),
    fx('checkpoint.planFrame', 'checkpoint', BoardCheckpoint,
      nodeProps<CheckpointNode>('checkpoint:plan:own', 'checkpoint', {
        kind: 'plan',
        open: true,
        openHeight: 240,
        title: 'Loose plan items',
        done: false,
        stepsDone: 0,
        stepsTotal: 1,
        steps: [{ key: 'step-own-1', text: 'Outside any checkpoint', done: false }],
        moreSteps: 0,
        waiting: [],
        moreWaiting: 0,
      })),
    fx('lane.open', 'lane', BoardLane,
      nodeProps<LaneNode>('lane:commits:NexusFlow', 'lane', {
        title: 'Commits · NexusFlow',
        caption: 'feat/NexusFlow-new-canvas-interaction',
        note: 'History capped at 12',
        more: 3,
        moreAtLeast: true,
        group: {
          open: true,
          openHeight: 400,
          holds: [],
          summary: { headline: '3 commits' },
        },
      })),
    fx('lane.folded', 'lane', BoardLane,
      nodeProps<LaneNode>('lane:docs', 'lane', {
        title: 'Documents',
        caption: 'Source documents',
        more: 0,
        group: {
          open: false,
          openHeight: 300,
          holds: ['doc:spec'],
          summary: {
            headline: '2 documents',
            detail: 'Design System Joint Plan',
            byline: 'Opus',
            warning: '1 draft',
          },
        },
      })),
    fx('document.full', 'document', BoardDocument,
      nodeProps<DocumentNode>('doc:spec', 'document', {
        title: 'Design System Joint Plan',
        role: 'design',
        status: 'approved',
        summary: 'Defines the design module boundaries and golden markup snapshots.',
        dimmed: false,
        sourceId: 'src-doc-1',
        filename: 'design-system-joint-plan.md',
        fresh: true,
      }), 'doc:spec'),
    fx('document.compact', 'document', BoardDocument,
      nodeProps<DocumentNode>('doc:ext', 'document', {
        title: 'External Reference Spec',
        role: 'reference',
        status: 'superseded',
        summary: 'Previous layout exploration.',
        dimmed: true,
        sourceId: 'src-doc-2',
        url: 'https://example.com/spec',
        compact: true,
      })),
    fx('commit.full', 'commit', BoardCommit,
      nodeProps<CommitNode>('commit:NexusFlow:abc1234', 'commit', {
        sha: 'abc1234',
        subject: 'feat(board): pin markup snapshots for every node kind',
        author: 'Anton',
        at: at.commit,
        fresh: true,
        pictures: [{ path: 'board-pictures/commit-shot.png', title: 'Commit shot' }],
      })),
    fx('commit.compact', 'commit', BoardCommit,
      nodeProps<CommitNode>('commit:NexusFlow:abc1234#2', 'commit', {
        sha: 'abc1234',
        subject: 'feat(board): pin markup snapshots for every node kind',
        author: 'Anton',
        at: at.commit,
        compact: true,
        fresh: true,
        pictures: [{ path: 'board-pictures/commit-shot.png', title: 'Commit shot' }],
      })),
    fx('placeholder.full', 'placeholder', BoardPlaceholder,
      nodeProps<PlaceholderNode>('placeholder:empty', 'placeholder', {
        text: 'No commits in this checkpoint yet.',
      })),
    fx('placeholder.compact', 'placeholder', BoardPlaceholder,
      nodeProps<PlaceholderNode>('placeholder:empty-compact', 'placeholder', {
        text: 'Nothing attached yet.',
        compact: true,
      })),
    fx('uncommitted.default', 'uncommitted', BoardUncommitted,
      nodeProps<UncommittedNode>('uncommitted:NexusFlow', 'uncommitted', {
        repoName: 'NexusFlow',
        repoPath: '/workspace/NexusFlow',
        title: '2 uncommitted files',
        numbers: '+48 -12',
        names: ['affected-e2e.mjs', 'cardMarkup.test.tsx'],
        firstFile: 'gui/scripts/affected-e2e.mjs',
        compact: true,
      })),
    fx('note.full', 'note', BoardNote,
      nodeProps<NoteNode>('note:1', 'note', {
        title: 'Retry disk save cleanly',
        text: 'Check **disk full** handling and `writeFile` error recovery.',
        pinned: true,
        archived: false,
        by: 'claude',
        at: at.created,
        updatedBy: 'user',
        updatedAt: at.updated,
        fresh: true,
        area: 'checkpoint:cp-1',
        step: 'step-1',
      })),
    fx('note.compact', 'note', BoardNote,
      nodeProps<NoteNode>('note:2', 'note', {
        title: 'Compact note title',
        text: 'A short markdown line with `inline code`.',
        pinned: false,
        archived: false,
        by: 'user',
        at: at.created,
        updatedBy: 'user',
        updatedAt: at.created,
        fresh: false,
        compact: true,
      })),
    fx('note.archived', 'note', BoardNote,
      nodeProps<NoteNode>('note:3', 'note', {
        title: 'Archived exploration note',
        text: 'No longer active.',
        pinned: false,
        archived: true,
        by: 'codex',
        at: at.created,
        updatedBy: 'codex',
        updatedAt: at.created,
        fresh: false,
      })),
    fx('file.fullImage', 'file', BoardFile,
      nodeProps<FileNode>('file:pic-full', 'file', {
        title: 'Board layout overview',
        text: 'Captured at 1440x900.',
        path: 'board-pictures/overview.png',
        fileType: 'image',
        pinned: true,
        archived: false,
        by: 'claude',
        at: at.created,
        updatedBy: 'claude',
        updatedAt: at.updated,
        fresh: true,
      })),
    fx('file.fullDoc', 'file', BoardFile,
      nodeProps<FileNode>('file:md-full', 'file', {
        title: 'Joint Plan',
        text: 'Read-only workspace file.',
        path: 'design/plans/joint-plan.md',
        fileType: 'markdown',
        readOnly: true,
        age: '2 h ago',
        pinned: false,
        archived: false,
        by: 'user',
        at: at.created,
        updatedBy: 'user',
        updatedAt: at.created,
        fresh: false,
      })),
    fx('file.compactPicture', 'file', BoardFile,
      nodeProps<FileNode>('file:pic-compact', 'file', {
        title: 'Split screenshot',
        text: 'Split view picture.',
        path: 'board-pictures/split.png',
        fileType: 'image',
        group: 'pictures',
        readOnly: true,
        age: '10 min ago',
        pinned: false,
        archived: false,
        by: 'user',
        at: at.created,
        updatedBy: 'user',
        updatedAt: at.created,
        fresh: false,
        compact: true,
      })),
    fx('file.compactDocumentRow', 'file', BoardFile,
      nodeProps<FileNode>('file:doc-row', 'file', {
        title: 'safety-net.md',
        text: '',
        path: 'design/packets/safety-net.md',
        folder: 'design/packets',
        fileType: 'markdown',
        group: 'documents',
        readOnly: true,
        age: '1 h ago',
        pinned: false,
        archived: false,
        by: 'user',
        at: at.created,
        updatedBy: 'user',
        updatedAt: at.created,
        fresh: false,
        compact: true,
      })),
    fx('file.compactGeneric', 'file', BoardFile,
      nodeProps<FileNode>('file:pdf-compact', 'file', {
        title: 'Architecture brief',
        text: 'Summary PDF attached to the checkpoint.',
        path: 'docs/architecture.pdf',
        fileType: 'pdf',
        pinned: false,
        archived: false,
        by: 'claude',
        at: at.created,
        updatedBy: 'claude',
        updatedAt: at.created,
        fresh: true,
        compact: true,
      })),
    fx('answer.text', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#1', 'answer', {
        variant: 'text',
        title: 'Short answer',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: null,
        text: 'By mapping **exact** paths before fallback.',
      })),
    fx('answer.codeMatches', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#2', 'answer', {
        variant: 'code',
        title: 'NexusFlow/gui/scripts/affected-e2e.mjs · 1–3',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: 'Details',
        language: 'ts',
        copy: 'export function getAffectedSpecs() {\n  return [];\n}',
        where: 'NexusFlow/gui/scripts/affected-e2e.mjs',
        file: 'gui/scripts/affected-e2e.mjs',
        start: 1,
        end: 3,
        check: { status: 'matches' },
      })),
    fx('answer.codeChanged', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#3', 'answer', {
        variant: 'code',
        title: 'NexusFlow/gui/src/index.css · 10–12',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: 'Details',
        language: 'css',
        copy: ':root {\n  --radius: 8px;\n}',
        where: 'NexusFlow/gui/src/index.css',
        file: 'gui/src/index.css',
        start: 10,
        end: 12,
        check: { status: 'changed', current: ':root {\n  --radius: 12px;\n}' },
      })),
    fx('answer.picture', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#4', 'answer', {
        variant: 'picture',
        title: 'Diagram screenshot',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: 'Pictures',
        alt: 'Diagram screenshot',
        src: 'board-pictures/answer.png',
        rawPath: 'board-pictures/answer.png',
      })),
    fx('answer.pictureMissing', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#4b', 'answer', {
        variant: 'picture',
        title: 'Missing picture',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: 'Pictures',
        alt: 'Missing picture',
        src: null,
        rawPath: 'board-pictures/missing.png',
      })),
    fx('answer.diagram', 'answer', BoardAnswerCard,
      nodeProps<AnswerNode>('qcard:q1.md#5', 'answer', {
        variant: 'diagram',
        title: 'Flow diagram',
        path: 'explain/q1.md',
        question: 'How does selection work?',
        heading: 'Diagram',
        source: 'flowchart TD\n  A["Start"] --> B["End"]',
      })),
    fx('step.tabbed', 'step', BoardRowHead,
      nodeProps<RowHeadNode>('rowhead:loose', 'step', {
        rowId: 'row:loose',
        title: 'Unassigned cards',
        state: 'plain',
        expanded: true,
        summary: '',
        empty: false,
        prominent: false,
        tabs: { active: 'media', media: 2, notes: 3 },
      })),
    fx('fold.default', 'fold', BoardFoldRow,
      nodeProps<FoldNode>('fold:row-1', 'fold', {
        rowId: 'row:step-1',
        title: 'Setup safety net',
        summary: '3 cards · 1 changed since',
        current: true,
        preview: 'Retry disk save cleanly',
        warning: '1 repo warning',
        holds: ['note:1'],
      })),
    fx('more.default', 'more', BoardMoreTile,
      nodeProps<MoreNode>('more:row-1', 'more', {
        rowId: 'row:commits',
        title: '+4 more',
        count: 4,
        rowTitle: 'Commits',
        holds: ['commit:NexusFlow:def5678'],
      })),
    fx('pager.default', 'pager', BoardPager,
      nodeProps<PagerNode>('pager:row-1', 'pager', {
        rowId: 'row:commits',
        title: 'Commits',
        page: 1,
        pages: 3,
        from: 5,
        to: 8,
        total: 12,
        holds: ['commit:NexusFlow:1112223'],
      })),
  ];
}

/** Every card the page draws: the golden test's, and the states the test has no card for (pinned, reading, archived, long text). */
export function cardFixtures(now: Date): CardFixture[] {
  const base = baseFixtures(now);
  const extra = [
    variant(base, 'note.full', 'note.pinned', { fresh: false }),
    variant(base, 'note.full', 'note.long', { title: LONG_TITLE, text: LONG_TEXT, fresh: false, pinned: false }),
    variant(base, 'note.compact', 'note.compactPinned', { pinned: true }),
    variant(base, 'note.compact', 'note.compactLong', { title: LONG_TITLE, text: LONG_TEXT }),
    variant(base, 'note.archived', 'note.compactArchived', { compact: true }),
    variant(base, 'file.fullImage', 'file.fullArchived', { archived: true, pinned: false, fresh: false }),
    variant(base, 'file.fullImage', 'file.fullReading', { fresh: false }, { reading: true }),
    variant(base, 'file.fullDoc', 'file.fullLong', { title: LONG_TITLE, text: LONG_TEXT }),
    variant(base, 'file.compactPicture', 'file.compactPinned', { pinned: true }),
    variant(base, 'file.compactPicture', 'file.compactArchived', { archived: true }),
    variant(base, 'file.compactPicture', 'file.compactReading', {}, { reading: true }),
    variant(base, 'file.compactGeneric', 'file.compactLong', { title: LONG_TITLE, text: LONG_TEXT, fresh: false }),
    variant(base, 'commit.full', 'commit.fullReading', { fresh: false }, { reading: true }),
    variant(base, 'commit.full', 'commit.fullLong', { subject: `${LONG_TITLE}: ${LONG_TEXT}`, fresh: false }),
    variant(base, 'commit.compact', 'commit.compactReading', { fresh: false }, { reading: true }),
    variant(base, 'commit.compact', 'commit.compactLong', { subject: `${LONG_TITLE}: ${LONG_TEXT}`, fresh: false }),
    variant(base, 'document.compact', 'document.compactReading', {}, { reading: true }),
    variant(base, 'document.full', 'document.long', { title: LONG_TITLE, summary: LONG_TEXT, fresh: false }),
    variant(base, 'answer.text', 'answer.textLong', { title: LONG_TITLE, question: LONG_TITLE, text: LONG_TEXT }),
    variant(base, 'answer.text', 'answer.textReading', {}, { reading: true }),
    variant(base, 'area.default', 'area.long', { title: LONG_TITLE, fresh: false }),
    variant(base, 'areaRow.default', 'areaRow.long', { title: LONG_TITLE, fresh: false }),
    variant(base, 'areaMini.checkpointMini', 'areaMini.long', { title: LONG_TITLE, nextOpenStep: LONG_TITLE, waitingQuestion: LONG_TITLE }),
  ];
  return [...base, ...extra];
}

/** The keys of the golden test's cards, in order. */
export const BASE_KEYS = baseFixtures(FIXED_NOW).map((fixture) => fixture.key);
