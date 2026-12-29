import { useQuery } from '@tanstack/react-query';

import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import { runningTerminals } from '../terminal/client.js';

export const RUNNING_TERMINALS_KEY = ['running-terminals'] as const;

/**
 * This browser's running terminals in every workspace. Updated via the multiplexed
 * server EventBus SSE stream while connected, with a 4 s fallback poll when disconnected.
 */
export function useRunningTerminals() {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: RUNNING_TERMINALS_KEY,
    queryFn: runningTerminals,
    refetchInterval: busConnected ? false : 4000,
    staleTime: 2000,
    retry: 1,
  });
}
