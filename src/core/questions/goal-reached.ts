/**
 * @module core/questions/goal-reached
 * An AI says that the goal of its workspace is reached, so the user can look at it and archive it. It is one small file
 * in the workspace. It holds until the user writes to an AI there again or says it is not done yet. Nothing here
 * archives: only the user does. Behind both the MCP tool `report_goal_reached` and `ctxspace goal-reached`.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';

import type { GoalReached } from '../../shared/plan.js';
import { atomicWriteJson } from '../../utils/fs-safety.js';
import { assertWorkspaceActive } from '../workspace/archive-guard.js';
import { findWorkspaceRoot, loadFeatureConfig } from '../workspace/workspace.js';
import { GOAL_TEXT_LIMIT, INPUT_REQUEST_HARNESS_LIMIT, cleanInputRequestText } from './attention.js';

const goalFile = (root: string) => path.join(root, '.contextspace', 'goal-reached.json');

/** A report the caller got wrong. The message says how to put it right, so it is shown as it is. */
export class GoalReachedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GoalReachedError';
  }
}

export interface GoalReachedInput {
  summary: unknown;
  caveats?: unknown;
  harness?: unknown;
}

/** One line: it is shown in a tooltip and on a small card. */
function text(value: unknown, name: string): string {
  const clean = cleanInputRequestText(value).replace(/\s+/g, ' ');
  if (clean.length > GOAL_TEXT_LIMIT) {
    throw new GoalReachedError(`The text of ${name} is ${clean.length} characters; keep it to ${GOAL_TEXT_LIMIT} or fewer and put the detail in the chat.`);
  }
  return clean;
}

/** Records that the goal is reached. A later report takes the place of an earlier one. */
export async function reportGoalReached(workspacePath: string, input: GoalReachedInput): Promise<GoalReached & { message: string }> {
  const feature = await loadFeatureConfig(workspacePath);
  if (!feature) throw new GoalReachedError('Workspace not found.');
  assertWorkspaceActive(feature, 'report its goal');
  const summary = text(input.summary, 'summary');
  if (!summary) throw new GoalReachedError('Say in the summary what was reached.');
  const caveats = text(input.caveats, 'caveats');
  const root = (await findWorkspaceRoot(workspacePath)) ?? workspacePath;
  const goal: GoalReached = {
    summary,
    ...(caveats ? { caveats } : {}),
    by: cleanInputRequestText(input.harness).slice(0, INPUT_REQUEST_HARNESS_LIMIT) || 'agent',
    at: new Date().toISOString(),
  };
  await fs.mkdir(path.dirname(goalFile(root)), { recursive: true });
  await atomicWriteJson(goalFile(root), goal);
  return {
    ...goal,
    message: 'The user sees that the goal is reached, with Archive beside it. Do not archive it yourself. Write the result in the chat and end your turn. A new message from the user takes the report back; report again when that work is done too.',
  };
}

/** The report that holds now. A missing or damaged file is none. */
export async function readGoalReached(root: string): Promise<GoalReached | null> {
  try {
    const { summary, caveats, by, at } = JSON.parse(await fs.readFile(goalFile(root), 'utf8')) as Record<string, unknown>;
    if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
    const words = cleanInputRequestText(summary).slice(0, GOAL_TEXT_LIMIT);
    const left = cleanInputRequestText(caveats).slice(0, GOAL_TEXT_LIMIT);
    return words ? { summary: words, ...(left ? { caveats: left } : {}), by: cleanInputRequestText(by).slice(0, INPUT_REQUEST_HARNESS_LIMIT) || 'agent', at } : null;
  } catch {
    return null;
  }
}

/** The work goes on: the user wrote to an AI again, or said that it is not done yet. */
export async function takeBackGoalReached(root: string): Promise<void> {
  await fs.rm(goalFile(root), { force: true });
}
