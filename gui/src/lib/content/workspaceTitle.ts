/**
 * The title used throughout the dashboard: the name saved on this device, the manifest name, then the branch.
 */
import type { Feature } from '../../types.js';

export function workspaceTitle(workspace: Pick<Feature, 'name' | 'branchName'>, customTitle?: string): string {
  return customTitle?.trim() || workspace.name?.trim() || workspace.branchName;
}
