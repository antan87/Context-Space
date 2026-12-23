/**
 * What is unfolded inside the open Area: its row, the page of that row, and the tab of the row that is not tied to a step.
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SteppedState } from './boardState.js';
import type { LooseTab } from './boardRows.js';

export interface OpenRow { areaId: string; rowId: string; page: number }

export function useOpenRow(stepped: SteppedState) {

  // Which row of the Area is open, and its page, if any (not saved). One at a time; it belongs to the Area it was opened in.
  const [openState, setOpenState] = useState<OpenRow | null>(null);
  const steppedAreaId = stepped?.areaId;
  const openRow = openState && openState.areaId === steppedAreaId ? openState.rowId : null;
  const openPage = openState && openState.areaId === steppedAreaId ? openState.page : 0;
  const openRef = useRef<{ rowId: string | null; page: number }>({ rowId: null, page: 0 });
  useLayoutEffect(() => { openRef.current = { rowId: openRow, page: openPage }; }, [openRow, openPage]);
  useEffect(() => {
    if (!stepped) setOpenState(null);
  }, [stepped]);
  // Which tab of the row that is not tied to a step shows, if one was chosen (not saved); it belongs to the Area it was chosen in
  const [tabState, setTabState] = useState<{ areaId: string; tab: LooseTab } | null>(null);
  const looseTab = tabState && tabState.areaId === steppedAreaId ? tabState.tab : undefined;
  useEffect(() => {
    if (!stepped) setTabState(null);
  }, [stepped]);
  const chooseTab = useCallback((areaId: string, tab: LooseTab) => {
    setTabState((curr) => (curr && curr.areaId === areaId && curr.tab === tab ? curr : { areaId, tab }));
  }, []);
  const showPlace = useCallback((areaId: string, place: { row: string | null; page: number; tab?: LooseTab }) => {
    if (place.tab) chooseTab(areaId, place.tab);
    setOpenState(place.row ? { areaId, rowId: place.row, page: place.page } : null);
  }, [chooseTab]);

  return { openState, setOpenState, openRow, openPage, openRef, looseTab, setTabState, chooseTab, showPlace };
}
