import { useQuery } from '@tanstack/react-query';

import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { runningTerminals } from '../../lib/requests/terminals.js';

export const RUNNING_TERMINALS_KEY = ['running-terminals'] as const;

/**
 * Polling cadence for running terminals:
 * - Zero polling when connected and no terminals are running (EventBus pushes start immediately).
 * - 4 s refresh while any terminal is running so `lastWorkAt` / "working" windows stay accurate,
 *   or whenever the EventBus SSE stream is disconnected.
 */
export function runningTerminalsRefetchInterval(busConnected: boolean, runningCount: number): number | false {
  if (!busConnected) return 4000;
  return runningCount > 0 ? 4000 : false;
}

/**
 * This browser's running terminals in every workspace. Updated via the multiplexed
 * server EventBus SSE stream while connected (zero idle polling when none run), with a
 * 4 s refresh while terminals are running or when disconnected.
 */
export function useRunningTerminals() {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: RUNNING_TERMINALS_KEY,
    queryFn: runningTerminals,
    refetchInterval: (query) => runningTerminalsRefetchInterval(busConnected, query.state.data?.length ?? 0),
    staleTime: 2000,
    retry: 1,
  });
}
