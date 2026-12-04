import { ApiError, apiFetch } from '../lib/api/client.js';
import type { ConfigResponse } from '../lib/api/queries.js';

const STARTUP_RETRY_MS = 8_000;
const TRANSIENT_STATUSES = new Set([502, 503, 504]);

type StartupConfig = ConfigResponse & {
  platform?: string;
  suggested?: { devDir?: string; workspacesDir?: string };
};

export async function loadStartupConfig(signal: AbortSignal): Promise<StartupConfig> {
  const requestSignal = AbortSignal.any([signal, AbortSignal.timeout(STARTUP_RETRY_MS)]);
  let delay = 250;

  for (;;) {
    requestSignal.throwIfAborted();
    try {
      const data = await apiFetch<StartupConfig>('/api/config', { signal: requestSignal });
      if (!data?.config || typeof data.exists !== 'boolean') {
        throw new Error('The local server returned an invalid configuration.');
      }
      return data;
    } catch (error) {
      // Network failures and temporary gateway errors can clear as the local
      // server starts. Other API errors need the user's attention immediately.
      const transient = error instanceof TypeError
        || (error instanceof ApiError && TRANSIENT_STATUSES.has(error.status));
      if (!transient || requestSignal.aborted) throw error;
      await new Promise((resolve) => setTimeout(resolve, delay));
      delay = Math.min(delay * 2, 1_000);
    }
  }
}
