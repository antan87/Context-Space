import { detectClaudeCliStatus } from '../harnesses/cliAvailability.js';

const cacheDurationMs = 5_000;
let cached: { usable: boolean; checkedAt: number } | undefined;

export function isClaudeCliUsableForDesktopTransfer(): boolean {
  if (!cached || Date.now() - cached.checkedAt >= cacheDurationMs) {
    const { usable } = detectClaudeCliStatus();
    // Age the cache from completion, since the sign-in probe can take several seconds.
    cached = { usable, checkedAt: Date.now() };
  }
  return cached.usable;
}
