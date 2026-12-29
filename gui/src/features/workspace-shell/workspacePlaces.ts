import { parseWorkspacePath, pathForSwitchingTo, workspacePath } from '../../lib/places/chatRoute.js';
import { ARCHIVED_RECORD_LABEL, ARCHIVED_SECTIONS, oldAddressToday, parseSection, SECTION_LABELS, type WorkspaceSection } from './destinations.js';

export const WORKSPACE_PLACES_KEY = 'ctxspace_workspace_places_v1';
export const WORKSPACE_PLACE_LIMIT = 100;

export interface WorkspacePlace {
  route: string;
  openedAt: number;
  areaName?: string;
}

export type WorkspacePlaces = ReadonlyMap<string, WorkspacePlace>;
type WorkspaceTarget = { branchName: string; archivedAt?: string };

function placeAddress(route: string) {
  const pathname = route.split(/[?#]/, 1)[0]!;
  const parsed = parseWorkspacePath(pathname);
  if (!parsed || (!Object.hasOwn(SECTION_LABELS, parsed.section) && !oldAddressToday(parsed.section))) return null;
  return { ...parsed, bare: /^\/workspaces\/[^/]+\/?$/.test(pathname) };
}

function routeSection(route: string, archived: boolean): WorkspaceSection | undefined {
  const address = placeAddress(route);
  if (!address) return undefined;
  return archived && address.bare ? 'overview' : parseSection(address.section);
}

/** The Board names an Area by id, and optionally a step within it by its plan key. */
export function boardPlaceOf(route: string): { area: string; step: string | null } | null {
  if (routeSection(route, false) !== 'board') return null;
  const destination = route.split('#', 1)[0]!;
  const queryStart = destination.indexOf('?');
  if (queryStart === -1) return null;
  const params = new URLSearchParams(destination.slice(queryStart + 1));
  const area = params.get('area');
  return area ? { area, step: params.get('step') } : null;
}

export function boardPlacePath(branchName: string, area?: string, step?: string): string {
  const board = workspacePath(branchName, 'board');
  if (!area) return board;
  const params = new URLSearchParams({ area });
  if (step) params.set('step', step);
  return `${board}?${params}`;
}

/** Keep the latest place for a workspace. The map is kept in decreasing visit order, including same-tick visits. */
export function recordWorkspacePlace(
  places: WorkspacePlaces, route: string, openedAt: number, areaName?: string,
): WorkspacePlaces {
  const address = placeAddress(route);
  if (!address || route.length > 2048 || !Number.isFinite(openedAt) || openedAt < 0 || openedAt > 8.64e15) return places;

  const old = places.get(address.workspace);
  if (old && old.openedAt > openedAt) return places;
  // A return to a saved address already has the Area's name, even before the Board has loaded.
  const name = areaName ?? (old?.route === route ? old.areaName : undefined);
  const place: WorkspacePlace = { route, openedAt, ...(name ? { areaName: name.slice(0, 240) } : {}) };
  const ordered = [...places].filter(([workspace]) => workspace !== address.workspace);
  return new Map([[address.workspace, place] as const, ...ordered]
    .sort((a, b) => b[1].openedAt - a[1].openedAt)
    .slice(0, WORKSPACE_PLACE_LIMIT));
}

/** Read the small device-local history defensively, including entries saved by another tab. */
export function readWorkspacePlaces(raw: string | null): WorkspacePlaces {
  const places = new Map<string, WorkspacePlace>();
  if (!raw) return places;
  try {
    const saved: unknown = JSON.parse(raw);
    if (!Array.isArray(saved)) return places;
    for (const entry of saved) {
      if (!entry || typeof entry.route !== 'string' || entry.route.length > 2048 ||
          typeof entry.openedAt !== 'number' || !Number.isFinite(entry.openedAt) || entry.openedAt < 0 || entry.openedAt > 8.64e15) continue;
      const address = placeAddress(entry.route);
      if (!address || places.has(address.workspace)) continue;
      places.set(address.workspace, {
        route: entry.route,
        openedAt: entry.openedAt,
        ...(typeof entry.areaName === 'string' && entry.areaName ? { areaName: entry.areaName.slice(0, 240) } : {}),
      });
      if (places.size === WORKSPACE_PLACE_LIMIT) break;
    }
  } catch {
    return places;
  }
  return places;
}

export function workspaceSwitchPath(workspace: WorkspaceTarget, currentPathname: string, places: WorkspacePlaces): string {
  const { branchName, archivedAt } = workspace;
  const saved = places.get(branchName)?.route;
  const route = saved ?? pathForSwitchingTo(branchName, currentPathname);
  const address = placeAddress(route);
  if (!address || address.workspace !== branchName ||
      (archivedAt && !ARCHIVED_SECTIONS.some((section) => section === address.section))) {
    return workspacePath(branchName, 'overview');
  }
  return route;
}

export function workspaceBackLabel(workspace: WorkspaceTarget, currentPathname: string, places: WorkspacePlaces): string {
  const route = workspaceSwitchPath(workspace, currentPathname, places);
  const section = routeSection(route, Boolean(workspace.archivedAt));
  const saved = places.get(workspace.branchName);
  const area = section === 'board' && saved?.route === route && boardPlaceOf(route) ? saved.areaName : undefined;
  const label = workspace.archivedAt && section === 'overview' ? ARCHIVED_RECORD_LABEL : SECTION_LABELS[section ?? 'board'];
  return `Back to: ${label}${area ? ` · ${area}` : ''}`;
}

/** Priority matches the sidebar's existing signals: questions, then a working CLI, then the last visit. */
export function workspacePlaceStatus(place: WorkspacePlace | undefined, questions: number, working: boolean, now: number): string {
  if (questions > 0) return `${questions} ${questions === 1 ? 'question' : 'questions'} for you`;
  if (working) return 'AI working';
  if (!place) return 'No recent visit';

  const opened = new Date(place.openedAt);
  const today = new Date(Math.max(now, place.openedAt));
  if (opened.toDateString() === today.toDateString()) {
    return `Opened ${opened.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })}`;
  }
  today.setDate(today.getDate() - 1);
  if (opened.toDateString() === today.toDateString()) return 'Opened yesterday';
  return `Opened ${opened.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`;
}
