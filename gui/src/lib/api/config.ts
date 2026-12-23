/** The user's settings. */
import { useQuery } from '@tanstack/react-query';
import type { ContextSpaceConfig } from '../../types.js';
import { apiFetch } from './client.js';

/** Shape of GET /api/config — the config is wrapped, not top-level. */
export interface ConfigResponse {
  exists: boolean;
  config: ContextSpaceConfig;
}

export function useConfig() {
  return useQuery({
    queryKey: ['config'],
    queryFn: ({ signal }) => apiFetch<ConfigResponse>('/api/config', { signal }),
  });
}
