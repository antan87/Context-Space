/**
 * @module core/board/board-schemas
 * Pure board limits, id predicates, and Zod field definitions. Kept free of
 * I/O imports so MCP tool registration does not eagerly load workspace/DB/Git
 * modules before a board or commit-note tool is invoked.
 */

import { z } from 'zod';

export const BOARD_LIMITS = {
  cards: 500,
  links: 1000,
  positions: 2000,
  /** Changes in one request, and nodes in one move. */
  changes: 100,
  nodes: 100,
  title: 200,
  body: 4000,
  description: 4000,
  label: 200,
  path: 1000,
  /** A position is a number between minus and plus this much. */
  coordinate: 1_000_000,
  /** The reason to look at a card. */
  look: 140,
  stepKey: 120,
} as const;

const UUID_SOURCE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UUID = new RegExp(`^${UUID_SOURCE}$`);
// The Board tab adds `#2` when two generated nodes would otherwise share an id.
const COPY = '(?:#[0-9]{1,3})?';
const CHECKPOINT = new RegExp(`^checkpoint:[\\p{L}\\p{N}][\\p{L}\\p{N}-]{0,89}${COPY}$`, 'u');
const DOCUMENT = new RegExp(`^document:${UUID_SOURCE}${COPY}$`);
// The repository comes first and may hold anything but separators; the hash after the last colon ends it.
// eslint-disable-next-line no-control-regex
const COMMIT_TARGET = /^commit:[^\\/\u0000-\u001f\u007f]{1,200}:[0-9a-f]{7,64}$/;
// eslint-disable-next-line no-control-regex
const COMMIT = new RegExp(`${COMMIT_TARGET.source.slice(0, -1)}${COPY}$`);

/** A card id of the database: `k` and five base-32 characters. */
export const DB_CARD_ID = /^k[0-9a-hjkmnp-tv-z]{5}$/;

/** True when `value` is an exact commit node id (`commit:<repo>:<sha>`, without `#copy`). */
export function isCommitAboutId(value: unknown): value is string {
  return typeof value === 'string' && COMMIT_TARGET.test(value);
}

/** Splits `commit:<repo>:<sha>` into its repository name and hex hash, or returns null. */
export function parseCommitAbout(value: unknown): { repo: string; sha: string } | null {
  if (!isCommitAboutId(value)) return null;
  const lastColon = value.lastIndexOf(':');
  if (lastColon <= 'commit:'.length) return null;
  return {
    repo: value.slice('commit:'.length, lastColon),
    sha: value.slice(lastColon + 1),
  };
}

/** The ways a node on the board is named, for messages and tool descriptions. */
export const BOARD_NODE_ID_FORMATS = {
  card: 'the id of a card on the board (a uuid)',
  checkpoint: 'checkpoint:<plan key>, the key PLAN.md gives the checkpoint (its title in lower case with dashes)',
  document: 'document:<source document id>',
  commit: 'commit:<repository folder name>:<commit hash>',
} as const;

/** Cards and links are told apart by where they are kept, not by their id: both are uuids. */
export const isBoardId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

/**
 * Whether `value` has the shape of a node id: a card id, or a generated node's. Only the shape is checked, because
 * generated nodes come and go (a commit leaves the recent ones, a checkpoint is renamed).
 */
export function isBoardNodeId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 400
    && (UUID.test(value) || CHECKPOINT.test(value) || DOCUMENT.test(value) || COMMIT.test(value));
}

/** Whether `value` has the shape of a plan step key: the words of the step in lower case joined with dashes, which the plan may cut at a dash or number (`-2`). */
export function isBoardStepKey(value: unknown): value is string {
  return typeof value === 'string' && value.length <= BOARD_LIMITS.stepKey && /^[\p{L}\p{N}][\p{L}\p{N}-]*$/u.test(value);
}

/** Whether `value` has the shape of an area id on the board: `checkpoint:<plan key>` or `plan:own`. */
export function isBoardAreaId(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 400 && (CHECKPOINT.test(value) || value === 'plan:own');
}

export const NOT_A_BOARD_NODE = `That is not a board node id. Use ${BOARD_NODE_ID_FORMATS.card}, ${BOARD_NODE_ID_FORMATS.checkpoint}, ${BOARD_NODE_ID_FORMATS.document}, or ${BOARD_NODE_ID_FORMATS.commit}.`;
const NOT_AN_AREA = `That is not a board area id. Use ${BOARD_NODE_ID_FORMATS.checkpoint} or plan:own, as board_read shows them.`;

const uuid = z.string().refine(isBoardId, 'An id is a uuid, as board_read shows it.');
const nodeId = z.string().refine(isBoardNodeId, NOT_A_BOARD_NODE);
const areaId = z.string().refine(isBoardAreaId, NOT_AN_AREA);
const stepKey = z.string().refine(isBoardStepKey, 'That is not a plan step key.');
const commitAboutId = z.string().refine(isCommitAboutId, `That is not a commit target. Use ${BOARD_NODE_ID_FORMATS.commit}.`);
const look = z.string().trim().min(1).max(BOARD_LIMITS.look).refine((text) => !/[\r\n\u0085\u2028\u2029]/.test(text), 'The reason to look is one line.');

/** The fields a change is made of, so another surface (the MCP tools) can offer the same limits. */
export const boardFields = {
  title: z.string().trim().min(1).max(BOARD_LIMITS.title),
  body: z.string().max(BOARD_LIMITS.body),
  path: z.string().trim().min(1).max(BOARD_LIMITS.path),
  description: z.string().max(BOARD_LIMITS.description),
  label: z.string().trim().max(BOARD_LIMITS.label),
  uuid,
  nodeId,
  area: areaId,
  step: stepKey,
  about: commitAboutId,
  look,
};

export const boardRequestId = z.string().regex(/^[\w.:@-]{1,100}$/).describe('A unique id for this Board request. Retry with the same id and inputs.');
