/**
 * @module commands/goal-reached
 * `ctxspace goal-reached "<summary>"`: an AI says that the goal of its workspace is reached. It does what the MCP tool
 * `report_goal_reached` does, for the AI tools that cannot use MCP.
 */

import { reportGoalReached } from '../core/questions/goal-reached.js';
import { assertWorkspaceWriteLocation, resolveWorkspaceQuiet } from '../core/workspace/resolve-workspace.js';
import { askHarness } from './ask.js';

export interface GoalReachedOptions {
  /** What was not tried, or is left for later. */
  caveats?: string;
  harness?: string;
  workspace?: string;
}

export async function goalReachedCommand(summary: string, options: GoalReachedOptions): Promise<void> {
  const workspacePath = await resolveWorkspaceQuiet(options.workspace);
  if (!workspacePath) throw new Error('No workspace here. Run this inside a workspace folder, or pass --workspace <path>.');
  if (!options.workspace) await assertWorkspaceWriteLocation(workspacePath);
  const result = await reportGoalReached(workspacePath, { summary, caveats: options.caveats, harness: askHarness(options, process.env) });
  console.log(result.message);
}
