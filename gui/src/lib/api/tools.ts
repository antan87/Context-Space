/** The AI tools and editors on this computer. */
import { useQuery } from '@tanstack/react-query';
import type { DetectedAI, DetectedEditor, HarnessInfo } from '../../types.js';
import { apiFetch } from './client.js';

/** AI detection starts each tool's program to ask its version, so callers enable it where it is shown. */
export function useAiDetect({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['ai-detect'],
    queryFn: ({ signal }) => apiFetch<DetectedAI[]>('/api/ai-detect', { signal }),
    enabled,
    staleTime: 60_000,
  });
}

/** The harnesses the app knows, from the server's registry. It only changes with a new app version. */
export function useHarnesses() {
  return useQuery({
    queryKey: ['harnesses'],
    queryFn: ({ signal }) => apiFetch<{ harnesses: HarnessInfo[] }>('/api/harnesses', { signal }),
    select: (data) => data.harnesses,
    staleTime: Infinity,
  });
}

export function useEditorDetect({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: ['editor-detect'],
    queryFn: ({ signal }) => apiFetch<DetectedEditor[]>('/api/editor-detect', { signal }),
    enabled,
    staleTime: 60_000,
  });
}
