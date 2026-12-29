import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AccountUsage } from '../../../../src/agent/conversation-types.js';
import { useClockTick } from '../../lib/useClockTick.js';
import { dashboardSessionFetch } from '../../lib/requests/terminals.js';

const usageKey = ['account-usage'];
const checkedKey = ['account-usage-checked'];
const failedKey = ['account-usage-failed'];
const checkKey = ['account-usage-check'];
/** Opening Usage again this soon after a check shows those numbers instead of asking the agents once more. */
const FRESH_MS = 30_000;

async function request(path: string, method: 'GET' | 'POST', signal?: AbortSignal): Promise<AccountUsage[]> {
  const response = await dashboardSessionFetch(path, { method, signal });
  if (!response.ok) throw new Error('Could not check usage.');
  return response.json();
}

/** The AI accounts' plans and limits. The top bar and the Usage page share one answer, and one check at a time. */
export function useAccountUsage() {
  const client = useQueryClient();
  const tick = useClockTick();
  // Every minute, what is already known: the last check and the reports of open chats. This starts no agent.
  const usage = useQuery({ queryKey: usageKey, queryFn: ({ signal }) => request('/api/usage', 'GET', signal), refetchInterval: 60_000, retry: false });
  const { data: checkedAt } = useQuery<number>({ queryKey: checkedKey, queryFn: () => 0, enabled: false, gcTime: Infinity });
  // Kept beside the answer, because every place that shows it must say the same.
  const { data: failed = false } = useQuery<boolean>({ queryKey: failedKey, queryFn: () => false, enabled: false, gcTime: Infinity });
  const mutation = useMutation({
    mutationKey: checkKey,
    mutationFn: () => request('/api/usage/check', 'POST'),
    onSuccess: async (accounts) => {
      // A read still on its way is older than this answer and must not replace it.
      await client.cancelQueries({ queryKey: usageKey });
      client.setQueryData(usageKey, accounts);
      client.setQueryData(checkedKey, Date.now());
      client.setQueryData(failedKey, false);
    },
    onError: () => { client.setQueryData(failedKey, true); },
  });
  const checking = useIsMutating({ mutationKey: checkKey }) > 0;
  const accounts = usage.data ?? [];
  const now = accounts.reduce((latest, account) => Math.max(latest, account.limits?.reportedAt ?? 0), Math.max(tick, checkedAt ?? 0));
  const check = () => { if (!client.isMutating({ mutationKey: checkKey })) mutation.mutate(); };
  return {
    accounts, now, checkedAt, checking, failed: failed && !checking, check,
    checkIfOld: () => { if (Date.now() - (client.getQueryData<number>(checkedKey) ?? 0) > FRESH_MS) check(); },
  };
}
