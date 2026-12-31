import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { browserPath, parseWorkspacePath } from '../../lib/places/chatRoute.js';
import { parseSection } from './destinations.js';
import { boardPlaceOf, boardPlacePath, readWorkspacePlaces, recordWorkspacePlace, WORKSPACE_PLACES_KEY } from './workspacePlaces.js';

function storedPlaces() {
  try {
    return readWorkspacePlaces(localStorage.getItem(WORKSPACE_PLACES_KEY));
  } catch {
    return null;
  }
}

export type RememberBoardPlace = (workspace: string, area?: { id: string; name: string; step?: string }) => void;

/** Watch router landings and explicit Board navigation. Nothing here changes the address. */
export function useWorkspacePlaces() {
  const { pathname, search, hash } = useLocation();
  const address = pathname + search + hash;
  const [places, setPlaces] = useState(() => storedPlaces() ?? readWorkspacePlaces(null));
  const latest = useRef(places);
  const lastLanding = useRef<string | null>(null);
  const record = useCallback((route: string, areaName?: string) => {
    const previous = latest.current;
    const updated = recordWorkspacePlace(previous, route, Date.now(), areaName);
    if (previous === updated) return;
    latest.current = updated;
    setPlaces(updated);
    try {
      localStorage.setItem(WORKSPACE_PLACES_KEY, JSON.stringify([...updated.values()]));
    } catch {
      // The current tab can still remember visits when storage is blocked or full.
    }
  }, []);

  useLayoutEffect(() => {
    if (lastLanding.current === address) return;
    lastLanding.current = address;
    const here = parseWorkspacePath(pathname);
    const saved = here && latest.current.get(here.workspace);
    // Board's plain address can be a cleaned switch, a reload, or browser Back. The Board itself
    // records when the person steps out of an Area.
    if (!search && !hash && here?.section === 'board' && saved && boardPlaceOf(saved.route)) {
      record(saved.route);
    } else {
      record(address);
    }
  }, [address, pathname, search, hash, record]);

  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== WORKSPACE_PLACES_KEY && event.key !== null) return;
      const updated = storedPlaces();
      if (!updated) return;
      latest.current = updated;
      setPlaces(updated);
    };
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  const rememberBoardPlace = useCallback<RememberBoardPlace>((workspace, area) => {
    const here = parseWorkspacePath(browserPath());
    if (here?.workspace !== workspace || parseSection(here.section) !== 'board') return;
    record(boardPlacePath(workspace, area?.id, area?.step), area?.name);
  }, [record]);

  return { places, rememberBoardPlace };
}
