import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import type { PhoneAccessShown, PhoneShown } from '../../../../src/shared/phone-access.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

const phonesKey = ['phones'];

export interface PhoneChange {
  readonly method: 'POST' | 'PUT' | 'DELETE';
  /** After `/api/phones`. */
  readonly path?: string;
  readonly body?: object;
}

async function request({ method, path = '', body }: PhoneChange | { method: 'GET'; path?: string; body?: undefined }, signal?: AbortSignal): Promise<PhoneAccessShown> {
  const response = await dashboardSessionFetch(`/api/phones${path}`, {
    method, signal, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  });
  const answer = await response.json().catch(() => ({})) as PhoneAccessShown & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? 'ContextSpace did not answer. Try again.');
  return answer;
}

/** The phones that may use some workspaces but not this one, and letting one of them use it too. */
export function usePhonesWithout(workspaceId: string) {
  const client = useQueryClient();
  const { data } = useQuery({ queryKey: phonesKey, queryFn: ({ signal }) => request({ method: 'GET' }, signal), retry: false });
  const { mutate, isPending } = useMutation({
    mutationFn: ({ id }: PhoneShown) => request({ method: 'POST', path: `/${encodeURIComponent(id)}/workspaces`, body: { workspace: workspaceId } }),
    onSuccess: async (now) => {
      await client.cancelQueries({ queryKey: phonesKey });
      client.setQueryData(phonesKey, now);
    },
    onError: () => client.invalidateQueries({ queryKey: phonesKey }),
  });
  const phones = data?.on ? data.phones.filter(({ workspaces, removalNotSaved }) => !removalNotSaved && workspaces !== 'all' && !workspaces.includes(workspaceId)) : [];
  return { phones, add: mutate, adding: isPending };
}

/** The phones that may reach this computer, and changing that. Every change answers with how it is now. */
export function usePhoneAccess() {
  const client = useQueryClient();
  const query = useQuery({
    queryKey: phonesKey, queryFn: ({ signal }) => request({ method: 'GET' }, signal), retry: false,
    // While a code is open, a phone can ask to connect at any moment.
    refetchInterval: ({ state: { data } }) => (data && data.pairing.step !== 'closed' ? 1_000 : data?.away?.on && !data.away.connected ? 2_000 : 10_000),
  });
  const mutation = useMutation({
    mutationFn: (change: PhoneChange) => request(change),
    onSuccess: async (now) => {
      // A read still on its way is older than this answer and must not replace it.
      await client.cancelQueries({ queryKey: phonesKey });
      client.setQueryData(phonesKey, now);
    },
    onError: () => client.invalidateQueries({ queryKey: phonesKey }),
  });
  return {
    access: query.data, unread: query.isError && !query.data, readAgain: () => void query.refetch(),
    change: mutation.mutate, busy: mutation.isPending, error: mutation.error?.message, forgetError: mutation.reset,
  };
}
