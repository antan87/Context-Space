/**
 * @module mcp/board-tools
 * Tools that let the AI work on the workspace board: put notes and the files it made on it, move things, and draw
 * lines between them. The user sees the board in the app and reviews it; the AI is expected to keep it in order itself.
 * The rules, limits and the file are core/board/board, which the app's board routes use as well.
 */

import { z } from 'zod';

import { planKey, type PlanFile } from '../core/plan/plan-file.js';
import {
  BOARD_LIMITS, BOARD_NODE_ID_FORMATS, DB_CARD_ID, boardFields, boardRequestId, isBoardId, isBoardNodeId, isBoardStepKey,
} from '../core/board/board-schemas.js';
import type { Board, BoardCard, BoardChange } from '../core/board/board.js';
import type { NexusFlowTool } from './tools.js';

const harness = z.string().max(40).optional().describe('Optional name of the assistant calling this, for example "claude" or "codex". The board shows it as the one who made the change.');
const revision = z.number().int().nonnegative().optional().describe('Optional. The board revision you read. If the board has changed since, nothing is changed and you are told to read it again. Leave it out to apply the change to the board as it is now.');
const x = z.number().min(-BOARD_LIMITS.coordinate).max(BOARD_LIMITS.coordinate);
const y = x;
const cardId = z.string().refine((id) => isBoardId(id) || DB_CARD_ID.test(id), 'Use a uuid or a database card id, as board_read shows it.').describe('The id of a card, as board_read shows it.');
const nodeId = z.string().refine((id) => isBoardNodeId(id) || DB_CARD_ID.test(id), 'That is not a board node id. Use a node id as board_read shows it.').describe(`A card id, or checkpoint:<plan key>, document:<document id> or commit:<repository>:<hash>, as board_read shows them.`);
const area = boardFields.area.describe('Which area on the board this card belongs to: checkpoint:<plan key> or plan:own, from areas in board_read. Leave it out when unsure and the board places it in a linked area or the current checkpoint.');

const rev = z.number().int().positive().optional().describe('Card rev from board_read. Refuses an edit of a changed card.');
const dbId = z.string().min(1).optional().describe('Database id from board_read. Required with a database revision or card rev.');
const step = z.string().trim().min(1).max(400);
const look = boardFields.look;

interface BoardToolContext { root: string; by: string; database: boolean; dbId?: string }

function friendly(error: unknown): string {
  if (error instanceof z.ZodError) {
    const issue = error.issues[0];
    return issue ? `${issue.path.length ? `${issue.path.join('.')}: ` : ''}${issue.message}` : 'The input is not valid.';
  }
  return error instanceof Error ? error.message : String(error);
}

/** The name a change is logged under: the tool's own, never `user`, which is the person at the app. */
async function actorOf(name: string | undefined): Promise<string> {
  const { boardActorName } = await import('../core/board/board.js');
  const actor = boardActorName(name);
  return !actor || actor === 'user' ? 'ai' : actor;
}

function boardTool<T extends z.ZodObject>(
  name: string,
  description: string,
  schema: T,
  action: (input: z.output<T>, ctx: BoardToolContext) => Promise<unknown>,
  hints: { readOnly?: boolean; destructive?: boolean; idempotent?: boolean } = {},
): NexusFlowTool {
  const inputSchema = z.toJSONSchema(schema, { io: 'input' });
  return {
    name,
    description,
    annotations: { readOnlyHint: hints.readOnly ?? false, destructiveHint: hints.destructive ?? false, idempotentHint: hints.idempotent ?? false, openWorldHint: false },
    inputSchema: {
      ...inputSchema,
      additionalProperties: false,
      properties: {
        ...inputSchema.properties,
        workspaceId: { type: 'string', description: 'Optional ID/branchName of the workspace. Defaults to the workspace this server is bound to (or the current directory). Interactive and full sessions may name another workspace; other roles get an error for a different workspace.' },
      },
    },
    handler: async (args, ctx) => {
      try {
        const { workspaceId: _workspaceId, ...input } = args;
        z.string().optional().parse(_workspaceId);
        const validated = schema.strict().parse(input) as z.output<T>;
        const [{ findWorkspaceRoot, loadFeatureConfig }, { storeOf }] = await Promise.all([
          import('../core/workspace/workspace.js'),
          import('../core/database/workspace-db-app.js'),
        ]);
        if (!(await loadFeatureConfig(ctx.workspacePath))) throw new Error('Workspace not found.');
        // This server can be started below the workspace root; the board lives at the root.
        const root = (await findWorkspaceRoot(ctx.workspacePath)) ?? ctx.workspacePath;
        const result = await action(validated, { root, by: await actorOf((validated as { harness?: string }).harness), database: storeOf(root) === 'database' });
        // Compact: a board read can be large, and the one reading it is a model.
        return { content: [{ type: 'text', text: JSON.stringify(result) }] };
      } catch (error) {
        const detail = error && typeof error === 'object' && 'detail' in error && typeof (error as { detail?: unknown }).detail === 'string'
          ? (error as { detail: string }).detail
          : undefined;
        const message = detail ?? friendly(error);
        return { isError: true, content: [{ type: 'text', text: message }] };
      }
    },
  };
}

async function boardPlan(ctx: BoardToolContext): Promise<PlanFile> {
  if (!ctx.database) {
    const { readPlanFile } = await import('../core/plan/plan-file-store.js');
    return (await readPlanFile(ctx.root)).plan;
  }
  const { planDbParts } = await import('../core/plan/plan-db-app.js');
  const { read } = await planDbParts(ctx.root, 0);
  ctx.dbId = read.dbId;
  return read.plan;
}

/** The key of the plan step that `given` names: a step's key, or its text in key form (markdown and case do not matter), whole or (12 characters or more) the start of it. */
async function resolveStep(ctx: BoardToolContext, given: string): Promise<string> {
  const plan = ctx.database ? await boardPlan(ctx)
    : await boardPlan(ctx).catch((error: unknown) => { throw new Error(`The plan could not be read: ${friendly(error)}`); });
  const steps = [...plan.steps, ...plan.checkpoints.flatMap((checkpoint) => checkpoint.steps)];
  const byKey = steps.find((candidate) => candidate.key === given.trim().toLowerCase());
  if (byKey) return byKey.key;
  const wanted = planKey(given);
  const formOf = (candidate: { text: string }) => planKey(candidate.text);
  const exact = steps.filter((candidate) => formOf(candidate) === wanted);
  const found = exact.length ? exact : wanted.length >= 12 ? steps.filter((candidate) => formOf(candidate).startsWith(wanted) || candidate.key.startsWith(wanted)) : [];
  if (found.length === 0) throw new Error(`No plan step matches "${given}". Name it by its key or its full text, as PLAN.md has it.`);
  if (found.length > 1) {
    const list = found.slice(0, 5).map((candidate) => `${candidate.key} ("${candidate.text.slice(0, 40)}${candidate.text.length > 40 ? '…' : ''}")`).join(', ');
    throw new Error(`More than one plan step matches "${given}": ${list}${found.length > 5 ? ', …' : ''}. Name one by its key.`);
  }
  return found[0]!.key;
}

/** The first step that is not done in `areaId` (or in the current area), when that area is a checkpoint or the plan's own. Never throws: no step is a fine answer. */
async function defaultStep(ctx: BoardToolContext, areaId: string | undefined): Promise<string | undefined> {
  const plan = ctx.database ? await boardPlan(ctx) : await boardPlan(ctx).catch(() => undefined);
  if (!plan) return undefined;
  const target = areaId ?? areasOf(plan).current;
  const steps = target === 'plan:own' ? plan.steps : plan.checkpoints.find((checkpoint) => `checkpoint:${checkpoint.key}` === target)?.steps;
  const key = steps?.find((candidate) => !candidate.done)?.key;
  return isBoardStepKey(key) ? key : undefined;
}

/** Makes one change and says what the board is now. */
async function change(ctx: BoardToolContext, input: { revision?: number; dbId?: string; stepIsHint?: boolean; rev?: number; requestId?: string; requestSource?: string }, make: BoardChange) {
  if (ctx.database) {
    const { rev, revision } = input;
    if (input.dbId === undefined && (rev !== undefined || revision !== undefined)) {
      throw new Error('Send the dbId from the same Board read as the revision or rev. Read the board again.');
    }
    const { changeBoardDb } = await import('../core/board/board-db-app.js');
    return changeBoardDb(ctx.root, [{ ...make, ...(rev !== undefined ? { rev } : {}) }], {
      by: ctx.by, revision, dbId: input.dbId ?? ctx.dbId, strictRevision: revision !== undefined,
      requestId: input.requestId, requestSource: input.requestSource,
    });
  }
  if (input.dbId !== undefined || input.rev !== undefined || input.requestId !== undefined) {
    throw new Error('This workspace uses the Board file. Read the board again before changing it.');
  }
  const { changeBoard } = await import('../core/board/board.js');
  const result = await changeBoard(ctx.root, [make], { by: ctx.by, revision: input.revision, stepIsHint: input.stepIsHint });
  return { ...result, revision: result.board.revision, savedCards: [] };
}

const cardOf = (board: Board, id: string | undefined): BoardCard | undefined => board.cards.find((card) => card.id === id);

const addCardSchema = z.object({
  kind: z.enum(['note', 'file']).describe('note for a short piece of text, file for a file you made that the user should see.'),
  title: boardFields.title.optional().describe(`The card's heading, up to ${BOARD_LIMITS.title} characters. Needed for a note. A file card is headed by its file name when you leave it out.`),
  body: boardFields.body.optional().describe(`Notes only. The text of the note, up to ${BOARD_LIMITS.body} characters.`),
  path: boardFields.path.optional().describe('File cards only. The file, relative to the workspace folder, such as docs/overview.html. It must already exist.'),
  description: boardFields.description.optional().describe(`File cards only. One or two sentences on what the file is and what to look at, up to ${BOARD_LIMITS.description} characters.`),
  pinned: z.boolean().optional().describe('Keep the card in front of the user. Default false.'),
  area: area.optional(),
  step: step.optional().describe('The plan step this card is about: its key or text (a unique start of 12+ characters will do). Left out, the first open step of its area.'),
  look: look.optional().describe(`One line on why a person should look at this card, up to ${BOARD_LIMITS.look} characters.`),
  x: x.optional().describe('Where to put it on the canvas, with y. Leave both out and the board places it.'),
  y: y.optional(),
  revision, dbId,
  requestId: boardRequestId.optional().describe('For a moved workspace, give a unique requestId for each new card and reuse it with the same inputs when retrying.'),
  harness,
});

const updateCardSchema = z.object({
  id: cardId,
  rev,
  title: boardFields.title.optional(),
  body: boardFields.body.optional().describe('Notes only. Replaces the text of the note.'),
  description: boardFields.description.optional().describe('File cards only. Replaces the description.'),
  pinned: z.boolean().optional(),
  archived: z.boolean().optional().describe('true to put the card away without losing it, false to bring it back.'),
  area: area.nullable().optional().describe('Move the card to another area (checkpoint:<plan key> or plan:own, from board_read; this drops a step not in it), or null to clear its assigned area so it follows its links or the current checkpoint.'),
  step: step.nullable().optional().describe('The plan step this card is about (its key or text), or null to clear.'),
  look: look.nullable().optional().describe('Why a person should look at this card, or null to clear.'),
  revision, dbId,
  harness,
});

const removeCardSchema = z.object({ id: cardId, revision, dbId, rev, harness });

const moveSchema = z.object({
  nodes: z.array(z.object({ id: nodeId, x: x.nullable(), y: y.nullable() }).strict()).min(1).max(BOARD_LIMITS.nodes)
    .describe(`What to place, up to ${BOARD_LIMITS.nodes} at a time: each one's id and its x and y on the canvas. Give x and y as null to forget a node's place. The app uses only the places of cards.`),
  revision, dbId,
  harness,
});

const linkSchema = z.object({
  from: nodeId.describe('Where the line starts.'),
  to: nodeId.describe('Where the line ends.'),
  label: boardFields.label.optional().describe(`A few words on how they relate, such as "explains" or "blocked by", up to ${BOARD_LIMITS.label} characters.`),
  revision, dbId,
  harness,
});

const unlinkSchema = z.object({
  id: boardFields.uuid.optional().describe('The id of the link, from board_read. Or give from and to instead.'),
  from: nodeId.optional(),
  to: nodeId.optional(),
  revision, dbId,
  harness,
});

const readSchema = z.object({
  cardId: cardId.optional().describe('Optional. The id of one card, to read it in full with its lines and place instead of the whole board.'),
  harness,
});

/** A note's body or a file card's description, as much as board_read shows of it for every card at once. */
const PREVIEW_CHARS = 300;

/** The card with a long body or description cut, and `truncated` saying so. */
function previewOf(card: BoardCard): BoardCard & { truncated?: true } {
  const text = card.kind === 'note' ? card.body : card.description;
  if (text.length <= PREVIEW_CHARS) return card;
  // Not in the middle of a character that takes two code units.
  const cut = text.slice(0, PREVIEW_CHARS).replace(/[\ud800-\udbff]$/, '');
  return { ...card, ...(card.kind === 'note' ? { body: cut } : { description: cut }), truncated: true };
}

export interface BoardAreaItem {
  id: string;
  title: string;
  done: boolean;
  current: boolean;
}

export interface BoardAreas {
  current: string | null;
  items: BoardAreaItem[];
}

/** The areas cards can belong to, and the one under way: the first checkpoint not done, else the last, else the plan's own. */
export function areasOf(plan: PlanFile): BoardAreas {
  const rawItems: Array<{ id: string; title: string; done: boolean }> = [];
  if (plan.steps.length > 0 || plan.decisions.some((decision) => !decision.done)) {
    rawItems.push({ id: 'plan:own', title: 'Plan', done: false });
  }
  for (const checkpoint of plan.checkpoints) {
    rawItems.push({ id: `checkpoint:${checkpoint.key}`, title: checkpoint.title, done: checkpoint.done });
  }

  const checkpointItems = rawItems.filter((entry) => entry.id.startsWith('checkpoint:'));
  const current = (checkpointItems.find((entry) => !entry.done) ?? checkpointItems.at(-1) ?? rawItems[0])?.id ?? null;
  return { current, items: rawItems.map((entry) => ({ ...entry, current: entry.id === current })) };
}

/** What a link or a position can name that is not a card: the plan's checkpoints and the source documents. */
async function linkTargets(ctx: BoardToolContext) {
  const { root } = ctx;
  const problems: string[] = [];
  let checkpoints: Array<{ id: string; title: string }> = [];
  let areas: BoardAreas = { current: null, items: [] };

  try {
    const plan = await boardPlan(ctx);
    checkpoints = plan.checkpoints.map((checkpoint) => ({ id: `checkpoint:${checkpoint.key}`, title: checkpoint.title }));
    areas = areasOf(plan);
  } catch (error) {
    if (ctx.database) throw error;
    problems.push(`The plan could not be read: ${friendly(error)}`);
  }

  const { loadWorkGuidance } = await import('../core/plan/work-guidance.js');
  const documents = await loadWorkGuidance(root)
    .then(({ documents }) => documents.map((document) => ({ id: `document:${document.id}`, title: document.title })))
    .catch((error) => { problems.push(`The source documents could not be read: ${friendly(error)}`); return []; });

  return { checkpoints, documents, areas, problems };
}

export const boardTools: NexusFlowTool[] = [
  boardTool(
    'board_read',
    `Read the workspace board: the cards people and AIs put on it, the lines between things, where things were moved to, the board's revision, and the areas cards can belong to (checkpoint:<plan key> or plan:own, with areas.current showing the checkpoint under way). Also lists the existing answers in explain/ as questions (path, question, area, parts, code blocks, and the copies that no longer match: read before you answer a question about how something works, fix what does not match, and see the skill contextspace-explain for the format). Also lists what a card or line can point at: the plan's checkpoints and the source documents, each with the node id to use, and the node id formats. Call it before you change the board, so you do not add what is already there. The board tab also draws the plan's checkpoints, the source documents and the new commits by itself; this lists only what was added or arranged by hand. To keep the answer small, a note's body and a file card's description longer than ${PREVIEW_CHARS} characters are cut and the card says "truncated": true; pass cardId to read that one card in full, with its lines and place.`,
    readSchema,
    async ({ cardId }, ctx) => {
      const { root } = ctx;
      const board = ctx.database
        ? await (await import('../core/board/board-db-app.js')).boardDbForApp(root)
        : await (await import('../core/board/board.js')).readBoard(root);
      if (cardId !== undefined) {
        const card = cardOf(board, cardId);
        if (!card) throw new Error(`There is no card with id ${cardId} on the board. Read the board again.`);
        return {
          revision: board.revision, ...("dbId" in board ? { dbId: board.dbId } : {}), card,
          links: board.links.filter((link) => link.from === cardId || link.to === cardId),
          ...(board.positions[cardId] ? { position: board.positions[cardId] } : {}),
        };
      }
      const [{ problems, areas, ...canLinkTo }, { readQuestions, summarizeAnswers }] = await Promise.all([
        linkTargets(ctx),
        import('../core/questions/questions.js'),
      ]);
      return {
        board: { ...board, cards: board.cards.map(previewOf) },
        areas,
        questions: summarizeAnswers(await readQuestions(root).catch(() => [])),
        canLinkTo: { ...canLinkTo, commits: `Not listed. Name one as ${BOARD_NODE_ID_FORMATS.commit}, with the hash as git log shows it (7 characters or more).` },
        nodeIds: BOARD_NODE_ID_FORMATS,
        limits: { cards: BOARD_LIMITS.cards, links: BOARD_LIMITS.links, positions: BOARD_LIMITS.positions },
        ...(problems.length ? { problems } : {}),
      };
    },
    { readOnly: true, idempotent: true },
  ),

  boardTool(
    'board_add_card',
    `Put a card on the board where the user sees it. Use kind "note" for something worth keeping in view: a finding, a question, a summary, a risk. Use kind "file" to SHOW something you made instead of describing it: a picture (png, jpg, gif or webp), an HTML page, a PDF, a Markdown document, a deck or a spreadsheet (an SVG opens as its source text, not as a picture). Write the file inside the workspace first, then give its path relative to the workspace folder; the card opens that file for the user. The file must exist, and only files the app can open are accepted (not links, hidden folders other than .claude, .agents and .github, or anything outside the workspace). Add a short description saying what to look at. Pass area (checkpoint:<plan key> or plan:own, from areas in board_read) to place it in that area, or leave it out when unsure so the board places it in a linked area or the current checkpoint. To tie the card to the plan or a document, call board_link next with the id this returns. On a moved workspace, pass a unique requestId and resend it with the same inputs to retry safely. The result includes the requestId used.`,
    addCardSchema,
    async ({ requestId, ...input }, ctx) => {
      const { kind, title, body, path, description, pinned, area, step, look, x, y, revision, dbId } = input;
      if ((x === undefined) !== (y === undefined)) throw new Error('Give both x and y to place the card, or neither.');
      const requestSource = JSON.stringify({ tool: 'board_add_card', by: ctx.by, ...input });
      if (ctx.database && requestId) {
        if (revision !== undefined && !dbId) throw new Error('Send the dbId from the same Board read as the revision.');
        const { replayBoardAdd } = await import('../core/board/board-db-app.js');
        const replay = await replayBoardAdd(ctx.root, requestId, requestSource, dbId);
        if (replay) return { revision: replay.revision, dbId: replay.board.dbId, requestId: replay.requestId, card: replay.savedCards.find((card) => card.id === replay.results[0]?.id) };
      }
      const stepKey = step !== undefined ? await resolveStep(ctx, step) : await defaultStep(ctx, area);
      const added = await change(ctx, { revision, dbId, requestId, requestSource, stepIsHint: step === undefined }, {
        op: 'add_card', kind, title, body, path, description, pinned,
        ...(area !== undefined ? { area } : {}),
        ...(stepKey ? { step: stepKey } : {}),
        ...(look !== undefined ? { look } : {}),
        ...(x !== undefined && y !== undefined ? { position: { x, y } } : {}),
      });
      const id = added.results[0]?.id;
      return { revision: added.revision, ...('dbId' in added.board ? { dbId: added.board.dbId } : {}), ...('requestId' in added ? { requestId: added.requestId } : {}), card: added.savedCards.find((card) => card.id === id) ?? cardOf(added.board, id) };
    },
  ),

  boardTool(
    'board_update_card',
    `Change a card you or someone else put on the board: its title, the text of a note (body), the description of a file card, whether it is pinned, whether it is archived, or which area it belongs to (pass an area id from board_read, or null to clear it; moving it drops a step not in that area). Only what you give changes. Archive a card that is done but worth keeping; use board_remove_card only for a card that was a mistake.`,
    updateCardSchema,
    async ({ id, title, body, description, pinned, archived, area, step, look, revision, dbId, rev }, ctx) => {
      const stepKey = typeof step === 'string' ? await resolveStep(ctx, step) : step;
      const { board, results } = await change(ctx, { revision, dbId, rev }, {
        op: 'update_card', id, title, body, description, pinned, archived,
        ...(area !== undefined ? { area } : {}),
        ...(stepKey !== undefined ? { step: stepKey } : {}),
        ...(look !== undefined ? { look } : {}),
      });
      return { revision: board.revision, ...('dbId' in board ? { dbId: board.dbId } : {}), card: cardOf(board, results[0]?.id ?? id) };
    },
    { idempotent: true },
  ),

  boardTool(
    'board_remove_card',
    `Delete a card for good, together with its lines and its place on the canvas. Use it for a card that was a mistake or a duplicate. To put a finished card away without losing it, use board_update_card with archived true instead. The file a file card shows is not touched. On a moved workspace, send the revision and dbId from board_read so the removal covers the card and its links.`,
    removeCardSchema,
    async ({ id, revision, dbId, rev }, ctx) => {
      const { board } = await change(ctx, { revision, dbId, rev }, { op: 'remove_card', id });
      return { revision: board.revision, removed: id };
    },
    { destructive: true },
  ),

  boardTool(
    'board_move',
    `Place cards on the canvas, by card id with x and y (pixels; y grows downward). The board remembers the places and keeps them. Move several in one call to lay cards out together, for example the cards about one checkpoint in a row beneath it. The app places the board's own checkpoints, documents and commits itself and ignores a place saved for them for now, so place only cards. Give x and y as null to make the board forget a node's place (the board remembers at most ${BOARD_LIMITS.positions} places).`,
    moveSchema,
    async ({ nodes, revision, dbId }, ctx) => {
      const { board } = await change(ctx, { revision, dbId }, { op: 'move', nodes });
      const forgotten = nodes.filter((node) => node.x === null).length;
      return { revision: board.revision, moved: nodes.length - forgotten, forgotten };
    },
    { idempotent: true },
  ),

  boardTool(
    'board_link',
    `Draw a line between two things on the board, with an optional short label saying how they relate. Use it to tie a card to the checkpoint or document it is about, or one card to another. The ends are node ids from board_read: a card id, checkpoint:<plan key>, document:<document id> or commit:<repository>:<hash>. A card must be on the board; the other kinds are only checked for their shape, because the board's own checkpoints, documents and commits come and go. The same two ends can be linked once in each direction.`,
    linkSchema,
    async ({ from, to, label, revision, dbId }, ctx) => {
      const { board, results } = await change(ctx, { revision, dbId }, { op: 'link', from, to, label });
      return { revision: board.revision, link: board.links.find((link) => link.id === results[0]?.id) };
    },
  ),

  boardTool(
    'board_unlink',
    `Remove a line from the board, by the link's id (from board_read) or by both of its ends. The things it joined stay.`,
    unlinkSchema,
    async ({ id, from, to, revision, dbId }, ctx) => {
      const { board, results } = await change(ctx, { revision, dbId }, { op: 'unlink', id, from, to });
      return { revision: board.revision, unlinked: results[0]?.id };
    },
    { destructive: true },
  ),
];
