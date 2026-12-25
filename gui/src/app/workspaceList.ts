import { workspaceTitle } from '../features/overview/workspaceTitle.js';
import type { WorktreeTitleOverride } from '../features/worktrees/worktreeStore.js';
import type { Feature, WorkspaceStatus } from '../types.js';
import { chatHomeTarget } from '../features/chat/chatHomeTarget.js';
import { workspaceSwitchPath, type WorkspacePlaces } from '../features/workspace-shell/workspacePlaces.js';

/** Whether a workspace belongs to the archived list. */
export const isArchivedWorkspace = (workspace: Pick<Feature, 'archivedAt'> | null | undefined): boolean => Boolean(workspace?.archivedAt);

type Listed = Pick<Feature, 'archivedAt' | 'name' | 'branchName' | 'description' | 'repos'>;

export type WorkspaceSortOption = 'opened-desc' | 'created-desc' | 'created-asc' | 'changes-desc' | 'name-asc' | 'repos-desc';

export function sortWorkspaces<T extends Listed & Pick<Feature, 'createdAt'>>(
  workspaces: readonly T[], sortBy: WorkspaceSortOption, places: WorkspacePlaces, statuses: Record<string, WorkspaceStatus>,
  customTitles?: Record<string, WorktreeTitleOverride>,
): T[] {
  const created = (workspace: T) => Date.parse(workspace.createdAt) || 0;
  const visitOrder = new Map([...places.keys()].map((branch, index) => [branch, index] as const));
  const recentRank = (workspace: T) => visitOrder.get(workspace.branchName) ?? visitOrder.size;
  return [...workspaces].sort((a, b) => {
    switch (sortBy) {
      case 'opened-desc': return recentRank(a) - recentRank(b) || created(b) - created(a);
      case 'created-desc': return created(b) - created(a);
      case 'created-asc': return created(a) - created(b);
      case 'changes-desc': return (statuses[b.branchName]?.changedFiles ?? 0) - (statuses[a.branchName]?.changedFiles ?? 0);
      case 'repos-desc': return (b.repos?.length ?? 0) - (a.repos?.length ?? 0);
      case 'name-asc': return workspaceTitle(a, customTitles?.[a.branchName]?.title).localeCompare(workspaceTitle(b, customTitles?.[b.branchName]?.title));
    }
  });
}

export function recentWorkspaces<T extends Pick<Feature, 'branchName'>>(workspaces: readonly T[], places: WorkspacePlaces, limit: number): T[] {
  const byBranch = new Map(workspaces.map((workspace) => [workspace.branchName, workspace] as const));
  const recent: T[] = [];
  for (const branch of places.keys()) {
    if (recent.length >= limit) break;
    const workspace = byBranch.get(branch);
    if (workspace) recent.push(workspace);
  }
  return recent;
}

/**
 * The workspaces in the Jump-to list: the active ones first, then the archived records, each marked, so a search
 * never opens a read-only record by mistake and typing "archived" finds them all.
 */
export function jumpTargets<T extends Listed>(workspaces: readonly T[], pathname: string, places: WorkspacePlaces, customTitles?: Record<string, WorktreeTitleOverride>) {
  const ordered = [...workspaces.filter((workspace) => !isArchivedWorkspace(workspace)), ...workspaces.filter(isArchivedWorkspace)];
  return ordered.map((workspace) => {
    const title = workspaceTitle(workspace, customTitles?.[workspace.branchName]?.title);
    return {
      workspace,
      branchName: workspace.branchName,
      description: workspace.description,
      title,
      detail: `${isArchivedWorkspace(workspace) ? 'Archived · ' : ''}${workspace.repos.length} repositories · ${title !== workspace.branchName ? workspace.branchName : workspace.description || 'Open workspace'}`,
      route: workspaceSwitchPath(workspace, pathname, places),
    };
  });
}

export function matchesJumpQuery(text: string, query: string): boolean {
  const searchable = text.toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => searchable.includes(word));
}

/** The workspace with exactly this name comes first, so a long list that is cut short never leaves it out. */
export function exactFirst<T extends { title: string; branchName: string; workspace: { name?: string } }>(targets: readonly T[], query: string): T[] {
  const name = query.trim().toLowerCase();
  const exact = ({ title, branchName, workspace }: T) => [title, branchName, workspace.name].some((known) => known?.toLowerCase() === name);
  return name ? [...targets.filter(exact), ...targets.filter((target) => !exact(target))] : [...targets];
}

/**
 * The workspaces the sidebar lists. Without a search it is the active list or the archived list. A search looks
 * through both: someone who types a name wants that workspace, and should not have to know which list holds it.
 */
export function workspacesForList<T extends Listed>(workspaces: readonly T[], showArchived: boolean, search: string, customTitles?: Record<string, WorktreeTitleOverride>): T[] {
  const query = search.trim().toLowerCase();
  if (!query) return workspaces.filter((workspace) => isArchivedWorkspace(workspace) === showArchived);
  return workspaces.filter((workspace) => {
    const repos = workspace.repos?.join(' ') ?? '';
    return `${customTitles?.[workspace.branchName]?.title ?? ''} ${workspace.name ?? ''} ${workspace.branchName} ${workspace.description ?? ''} ${repos}`.toLowerCase().includes(query);
  });
}

/**
 * Where the bare /workspaces address goes: the workspace being read while it still exists, else the chat the person
 * was last in, else the first active workspace. Only active workspaces count, so a deleted workspace's address is not
 * returned to and an archived record is never the default. Null when there is none, which sends the person to start one.
 */
export function defaultWorkspaceTarget(
  activeIds: readonly string[],
  current: string | null,
  lastChat: string | null,
  openTabs: readonly string[],
): string | null {
  if (current && activeIds.includes(current)) return current;
  return chatHomeTarget(lastChat, openTabs, activeIds) ?? activeIds[0] ?? null;
}

/** The open session tabs that belong to an archived workspace: a record has no session, so none of them should stay. */
export function archivedTabs(openTabs: readonly string[], workspaces: readonly Pick<Feature, 'archivedAt' | 'branchName' | 'id'>[]): string[] {
  const archived = new Set(workspaces.filter(isArchivedWorkspace).flatMap((workspace) => [workspace.branchName, workspace.id]));
  return openTabs.filter((tab) => archived.has(tab));
}
