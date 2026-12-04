/**
 * The name a workspace goes by on the Overview: the same name the left bar shows (its name, else its id), so a
 * person finds the same words in both places. A title the developer gave it on this device comes first. Its
 * description is the card's goal line, not its name.
 */
import type { Feature } from '../../types.js';

export function workspaceTitle(workspace: Pick<Feature, 'name' | 'branchName'>, customTitle?: string): string {
  return customTitle?.trim() || workspace.name?.trim() || workspace.branchName;
}
