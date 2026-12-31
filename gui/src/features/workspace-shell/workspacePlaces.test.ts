import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  boardPlaceOf, boardPlacePath, readWorkspacePlaces, recordWorkspacePlace, WORKSPACE_PLACE_LIMIT,
  workspaceBackLabel, workspacePlaceStatus, workspaceSwitchPath, type WorkspacePlaces,
} from './workspacePlaces.js';
import { setTimeFormat } from '../../lib/time.js';

const alpha = { branchName: 'feat/alpha' };
const beta = { branchName: 'beta' };
const empty: WorkspacePlaces = new Map();

beforeAll(() => setTimeFormat({ clock: '24', date: 'dmy' }));
afterAll(() => setTimeFormat({ clock: 'auto', date: 'auto' }));

describe('workspace places', () => {
  it('records and reloads a separate address and time for each workspace', () => {
    const route = boardPlacePath(alpha.branchName, 'area:checkpoint:billing', 'ship/export & print');
    const before = recordWorkspacePlace(empty, route, 100, 'Billing & invoices');
    const places = recordWorkspacePlace(before, '/workspaces/beta/chat', 200);
    const reloaded = readWorkspacePlaces(JSON.stringify([...places.values()]));
    expect(empty.size).toBe(0);
    expect(reloaded).toEqual(places);
    expect([...reloaded.keys()]).toEqual(['beta', 'feat/alpha']);
    expect(reloaded.get(alpha.branchName)).toEqual({ route, openedAt: 100, areaName: 'Billing & invoices' });
    expect(boardPlaceOf(workspaceSwitchPath(alpha, '/workspaces/beta/chat', reloaded))).toEqual({
      area: 'area:checkpoint:billing', step: 'ship/export & print',
    });
    expect(workspaceSwitchPath(beta, route, reloaded)).toBe('/workspaces/beta/chat');
  });

  it('updates the last place in a workspace and keeps the Area name when revisiting its saved address', () => {
    const route = boardPlacePath(alpha.branchName, 'area:billing');
    const places = recordWorkspacePlace(empty, route, 100, 'Billing');
    const reopened = recordWorkspacePlace(places, route, 300);
    expect(reopened.get(alpha.branchName)).toEqual({ route, openedAt: 300, areaName: 'Billing' });
    const moved = recordWorkspacePlace(reopened, '/workspaces/feat%2Falpha/documents', 400);
    expect(moved.get(alpha.branchName)).toEqual({ route: '/workspaces/feat%2Falpha/documents', openedAt: 400 });
    expect(recordWorkspacePlace(moved, route, 200)).toBe(moved);
  });

  it('caps the list and drops the oldest, including when a previously old workspace is reopened', () => {
    let places = empty;
    for (let i = 0; i < WORKSPACE_PLACE_LIMIT + 1; i++) {
      places = recordWorkspacePlace(places, '/workspaces/ws-' + i + '/board', i);
    }
    expect(places.size).toBe(WORKSPACE_PLACE_LIMIT);
    expect(places.has('ws-0')).toBe(false);
    places = recordWorkspacePlace(places, '/workspaces/ws-1/documents', 200);
    places = recordWorkspacePlace(places, '/workspaces/new/chat', 200);
    expect([...places.keys()].slice(0, 2)).toEqual(['new', 'ws-1']);
    expect(places.has('ws-2')).toBe(false);
    expect(places.size).toBe(WORKSPACE_PLACE_LIMIT);
  });

  it('ignores non-workspace and malformed addresses and recovers after invalid storage', () => {
    for (const route of ['/overview', '/workspaces', '/workspaces/', '/workspaces/new/unknown', '/workspaces/%GG/chat',
      '/workspaces/alpha/board/extra', '//example.com/workspaces/alpha/chat']) {
      expect(recordWorkspacePlace(empty, route, 100)).toBe(empty);
    }
    expect(readWorkspacePlaces('{invalid')).toEqual(empty);
    expect(readWorkspacePlaces('{"beta":"/workspaces/beta/chat"}')).toEqual(empty);
    const mixed = readWorkspacePlaces(JSON.stringify([
      null, { route: '/settings', openedAt: 100 }, { route: '/workspaces/beta/chat', openedAt: '100' },
      { route: '/workspaces/beta/chat', openedAt: 150 }, { route: '/workspaces/beta/board', openedAt: 100 },
    ]));
    expect([...mixed.values()]).toEqual([{ route: '/workspaces/beta/chat', openedAt: 150 }]);
  });

  it('uses the existing section fallback for a workspace with no visit and keeps its home from outside workspaces', () => {
    expect(workspaceSwitchPath(alpha, '/workspaces/beta/documents', empty)).toBe('/workspaces/feat%2Falpha/documents');
    expect(workspaceSwitchPath(beta, '/overview', empty)).toBe('/workspaces/beta/plan');
    expect(workspaceSwitchPath(beta, '/workspaces/feat%2Falpha/board', empty)).toBe('/workspaces/beta/board');
  });

  it('lets archived workspaces reopen permitted places and takes disallowed places to the record', () => {
    const archived = { ...beta, archivedAt: '2026-12-03' };
    const chat = recordWorkspacePlace(empty, '/workspaces/beta/chat', 100);
    expect(workspaceSwitchPath(archived, '/overview', chat)).toBe('/workspaces/beta');
    expect(workspaceSwitchPath(archived, '/workspaces/alpha/skills', empty)).toBe('/workspaces/beta');
    const area = boardPlacePath('beta', 'plan:own');
    const board = recordWorkspacePlace(chat, area, 200, 'Loose steps');
    expect(workspaceSwitchPath(archived, '/overview', board)).toBe(area);
    expect(workspaceBackLabel(archived, '/overview', chat)).toBe('Back to: Record');
  });

  it('names the actual section and an Area only when its name is known', () => {
    const route = boardPlacePath(alpha.branchName, 'area:billing');
    const board = recordWorkspacePlace(empty, route, 100);
    const named = recordWorkspacePlace(board, route, 200, 'Billing');
    expect(workspaceBackLabel(alpha, '/overview', board)).toBe('Back to: Board');
    expect(workspaceBackLabel(alpha, '/overview', named)).toBe('Back to: Board · Billing');
    expect(workspaceBackLabel(beta, '/workspaces/alpha/sessions', named)).toBe('Back to: Session history');
    expect(workspaceBackLabel(beta, '/workspaces/alpha/chat', named)).toBe('Back to: Chat');
    expect(workspaceBackLabel(beta, '/workspaces/alpha/plan', named)).toBe('Back to: Board');
    expect(boardPlaceOf('/workspaces/beta/chat?area=elsewhere')).toBeNull();
  });
});

describe('workspace place status', () => {
  it('prioritizes question counts and running CLI over the opened time', () => {
    const now = new Date(2026, 11, 3, 21, 0).getTime();
    const place = { route: '/workspaces/beta/chat', openedAt: new Date(2026, 11, 3, 20, 51).getTime() };
    expect(workspacePlaceStatus(place, 1, true, now)).toBe('1 question for you');
    expect(workspacePlaceStatus(place, 3, false, now)).toBe('3 questions for you');
    expect(workspacePlaceStatus(place, 0, true, now)).toBe('AI working');
    expect(workspacePlaceStatus(place, 0, false, now)).toBe('Opened 20:51');
    const justAfterMidnight = new Date(2026, 11, 4, 0, 1).getTime();
    expect(workspacePlaceStatus(place, 0, false, justAfterMidnight)).toBe('Opened yesterday');
    expect(workspacePlaceStatus(undefined, 0, false, now)).toBe('No recent visit');
  });
});
