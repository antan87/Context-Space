/** The services of a workspace: what runs, and starting and stopping it. */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import { useEventBusConnected } from '../../lib/api/useAppEventBus.js';
import type {
  OrchestrationDetection,
  ProcfileSuggestion,
  RunningOrchestrator,
  RunningService,
  ServiceConfig,
  ServiceFailure,
} from '../../types.js';

export interface WorkspaceServicesResponse {
  services: ServiceConfig[];
  orchestrationTools: OrchestrationDetection[];
  runningState: RunningService[];
  runningOrchestrators: RunningOrchestrator[];
  /** Why services did not start or stopped unexpectedly (older servers omit it). */
  failures?: ServiceFailure[];
  /** Procfile.dev suggestions when nothing is declared (older servers omit it). */
  suggestions?: ProcfileSuggestion[];
}

/** Detected services + running state for a workspace. EventBus pushes start/stop; light safety poll only while services run. */
export function useWorkspaceServices(wsId: string | null) {
  const busConnected = useEventBusConnected();
  return useQuery({
    queryKey: ['workspace-services', wsId],
    queryFn: ({ signal }) => apiFetch<WorkspaceServicesResponse>(`/api/workspace/${encodeURIComponent(wsId!)}/services`, { signal }),
    enabled: !!wsId,
    refetchInterval: (query) => {
      if (!busConnected) return 3000;
      const data = query.state.data;
      const hasRunning = (data?.runningState.length ?? 0) > 0 || (data?.runningOrchestrators.length ?? 0) > 0;
      return hasRunning ? 15_000 : false;
    },
    retry: 1,
  });
}

type ServiceAction = 'start' | 'stop' | 'restart';

/**
 * Start/stop/restart a single service, or (with no `service`) all services.
 * The server re-detects configs — no command is ever sent from the client.
 */
export function useServiceAction(wsId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ action, service }: { action: ServiceAction; service?: string }) => {
      const base = `/api/workspace/${encodeURIComponent(wsId)}/services`;
      const path = service
        ? `${base}/${encodeURIComponent(service)}/${action}`
        : `${base}/${action}`; // bulk start/stop only
      return apiFetch<{ success: boolean }>(path, { method: 'POST' });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['workspace-services', wsId] });
      queryClient.invalidateQueries({ queryKey: ['workspaces-status'] });
    },
  });
}
