import { useQuery } from '@tanstack/react-query';
import { apiFetch } from '../../lib/api/client.js';
import type { AISession, TranscriptMessage } from '../../types.js';

const NONE: TranscriptMessage[] = [];

/** What was said in a saved session. A session may have gone on since, so it is read each time it is opened. */
export function useTranscript({ assistant, id }: Pick<AISession, 'assistant' | 'id'>) {
  const { data = NONE, isFetching } = useQuery({
    queryKey: ['session-transcript', assistant, id],
    queryFn: async ({ signal }) => (await apiFetch<{ messages?: TranscriptMessage[] }>(`/api/session/${assistant}/${id}/transcript`, { signal })).messages ?? NONE,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return { transcript: data, transcriptLoading: isFetching };
}
