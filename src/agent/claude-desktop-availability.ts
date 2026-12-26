import {
  CLI_PROBE_NEGATIVE_TTL_MS,
  CLI_PROBE_POSITIVE_TTL_MS,
  detectClaudeCliStatus,
} from '../harnesses/cliAvailability.js';

let cached: { usable: boolean; expiresAt: number } | undefined;
let inFlight: Promise<boolean> | undefined;

export function isClaudeCliUsableForDesktopTransfer(options?: { refresh?: boolean }): Promise<boolean> {
  if (inFlight) return inFlight;

  if (!options?.refresh && cached && Date.now() < cached.expiresAt) {
    return Promise.resolve(cached.usable);
  }

  const pending = detectClaudeCliStatus({ refresh: true }).then(({ usable }) => {
    // Age the cache from completion, since the sign-in probe can take several seconds.
    const ttl = usable ? CLI_PROBE_POSITIVE_TTL_MS : CLI_PROBE_NEGATIVE_TTL_MS;
    cached = { usable, expiresAt: Date.now() + ttl };
    return usable;
  }).finally(() => {
    inFlight = undefined;
  });

  inFlight = pending;
  return pending;
}
